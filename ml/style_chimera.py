#!/usr/bin/env python3
"""Style transfer for generated LilyPond pages ("chimera" pages).

A donor is a real tab PDF from the local library (picked by style_survey.py).
From it we take:
  - the fret digit glyphs, as bitmaps rendered from the donor's own fonts
    (the page is re-rendered with all line art removed, so the glyphs come
    out clean; the PDF text layer says which digit each one is);
  - where a digit sits relative to its string line, its size relative to
    the string spacing, its side bearings (how the font spaces the digits of
    a two-digit number);
  - the tab line thickness and darkness, and whether (and how far) the line
    is cut around the digits ("white-out").

A LilyPond page (from gen_pieces.py) is rendered, its tab lines and fret
digits are erased and drawn again in the donor's style. The music, notation
staff, stems, bar lines etc. stay LilyPond's. Ground truth stays exact: each
new digit goes where LilyPond put the note, and the page is written back as
a PDF whose point-and-click links (same URIs, so train.js finds the notes in
the piece's .json) now carry the boxes of the new glyphs.

Usage:
  python ml/style_chimera.py DONORS_JSON LIB_DIR SRC_DIR OUT_DIR [PIECES_PER_DONOR] [SEED]
Needs PyMuPDF, numpy, opencv (not part of the app).
"""

import json
import os
import random
import re
import shutil
import sys

import cv2
import fitz
import numpy as np

from style_common import detect_staffs, line_rows, render_gray

LINK_RE = re.compile(r':(\d+):(\d+):\d+$')
OUT_DPI = 300


# ---------------------------------------------------------------------------
# Donor profile

def text_only(doc, pno):
    """A copy of one page with all line art removed (text kept)."""
    d2 = fitz.open()
    d2.insert_pdf(doc, from_page=pno, to_page=pno)
    p = d2[0]
    p.add_redact_annot(p.rect, fill=False)
    p.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE, graphics=fitz.PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED,
                       text=fitz.PDF_REDACT_TEXT_NONE)
    return d2, p


def fret_chars(page):
    """(digit, char bbox, span id, font size) for the chars of digit-only text items."""
    out, sid = [], 0
    for b in page.get_text('rawdict')['blocks']:
        for l in b.get('lines', []):
            if abs(l['dir'][1]) > 0.01:
                continue
            for s in l['spans']:
                chars = [c for c in s['chars'] if c['c'].strip()]
                txt = ''.join(c['c'] for c in chars)
                if txt.isdigit() and 1 <= len(txt) <= 2:
                    out += [(c['c'], c['bbox'], sid, round(s['size'], 1)) for c in chars]
                sid += 1
    return out


def ink_box(a, thresh=40):
    ys, xs = np.nonzero(a > thresh)
    if len(xs) == 0:
        return None
    return xs.min(), ys.min(), xs.max() + 1, ys.max() + 1


def profile_donor(path, spacing_pt, max_pages=8, target_sp=48):
    """Glyph pool and line style of one donor PDF."""
    dpi = target_sp / spacing_pt * 72
    doc = fitz.open(path)
    glyphs = {str(d): [] for d in range(10)}
    sps, thick, darkness, through, gaps, page_used = [], [], [], [], [], []
    for pno in range(min(doc.page_count, max_pages)):
        page = doc[pno]
        orig, scale = render_gray(page, dpi)
        tabs = [s for s in detect_staffs(orig) if s['kind'] == 'tab']
        if not tabs:
            continue
        _, tp = text_only(doc, pno)
        txt, _ = render_gray(tp, dpi)
        alpha = 255 - txt.astype(np.int16)
        n_before = sum(len(v) for v in glyphs.values())
        for ch, bb, sid, size in fret_chars(page):
            x0, y0, x1, y1 = [v * scale for v in bb]
            cy = (y0 + y1) / 2
            tab = next((t for t in tabs if t['lines'][0] - t['spacing'] < cy < t['lines'][5] + t['spacing']), None)
            if tab is None:
                continue
            sp = tab['spacing']
            X0, X1 = int(x0) - 1, int(np.ceil(x1)) + 1
            Y0, Y1 = int(y0 - 0.2 * sp), int(np.ceil(y1 + 0.2 * sp))
            crop = alpha[max(0, Y0):Y1, max(0, X0):X1].copy()
            # Drop ink cut by the window's top or bottom: parts of the digits
            # above and below in a chord (the char box is taller than a string gap).
            n, lab = cv2.connectedComponents((crop > 40).astype(np.uint8), connectivity=8)
            edge = set(np.unique(lab[0])) | set(np.unique(lab[-1]))
            for e in edge - {0}:
                crop[lab == e] = 0
            ib = ink_box(crop)
            if ib is None:
                continue
            gx0, gy0, gx1, gy1 = ib[0] + max(0, X0), ib[1] + max(0, Y0), ib[2] + max(0, X0), ib[3] + max(0, Y0)
            icy = (gy0 + gy1) / 2
            li = int(np.argmin([abs(icy - L) for L in tab['lines']]))
            L = tab['lines'][li]
            off = (icy - L) / sp
            if abs(off) > 0.5 or (gy1 - gy0) > 1.2 * sp:
                continue
            g = crop[ib[1]:ib[3], ib[0]:ib[2]].clip(0, 255).astype(np.uint8)
            # Side bearings (char advance minus ink), for setting two-digit numbers.
            glyphs[ch].append({'img': g, 'off': off, 'sp': sp, 'size': size,
                               'lsb': (gx0 - x0) / sp, 'rsb': (x1 - gx1) / sp})
            sps.append(sp)
            # Line passing through the glyph box (no white-out)?
            row = int(round(L))
            seg_o = orig[row, gx0:gx1] < 128
            seg_t = txt[row, gx0:gx1] < 128
            through.append(float((seg_o & ~seg_t).sum() > 0.25 * max(1, (~seg_t).sum())))
            # Gap between glyph ink and the line, to the left.
            lim = int(0.8 * sp)
            left = orig[row, max(0, gx0 - lim):gx0][::-1] < 128
            if left.any():
                gaps.append(int(np.argmax(left)) / sp)
        # Line thickness and darkness, at columns away from glyphs.
        for t in tabs:
            for L in t['lines']:
                cols = np.linspace(t['x0'] + 5, t['x1'] - 5, 40).astype(int)
                for c in cols:
                    y0 = int(L - 0.3 * t['spacing'])
                    prof = 255 - orig[y0:int(L + 0.3 * t['spacing']) + 1, c].astype(float)
                    if prof.max() < 100 or (txt[y0:y0 + len(prof), c] < 200).any():
                        continue
                    thick.append(prof.sum() / prof.max())
                    darkness.append(prof.max())
        if sum(len(v) for v in glyphs.values()) > n_before:
            page_used.append(pno)
    # Fret numbers only: the most common text size (fingerings, string
    # numbers, smaller grace digits use other sizes).
    sizes = [g['size'] for v in glyphs.values() for g in v]
    main = max(set(sizes), key=sizes.count) if sizes else 0
    glyphs = {d: [g for g in v if abs(g['size'] - main) < 0.15][:8] for d, v in glyphs.items()}
    missing = [d for d, v in glyphs.items() if not v]
    return {
        'path': path, 'dpi': dpi, 'pages': page_used,
        'glyphs': glyphs, 'missing': missing,
        'sp': float(np.median(sps)),
        'thick_sp': float(np.median(thick) / np.median(sps)),
        'line_gray': int(255 - np.median(darkness)),
        'whiteout': float(np.mean(through)) < 0.5,
        'pad_sp': float(np.median(gaps)) if gaps else 0.0,
        'pair_gap_sp': float(np.median([g['rsb'] for v in glyphs.values() for g in v]) +
                             np.median([g['lsb'] for v in glyphs.values() for g in v])) if sps else 0.05,
        'height_sp': float(np.median([g['img'].shape[0] / g['sp'] for v in glyphs.values() for g in v])),
        'off_sp': float(np.median([g['off'] for v in glyphs.values() for g in v])),
    }


# Digits a donor never prints (a piece in open position has no 9) come from
# the system font that looks most like the donor's own digits.
FALLBACK_FONTS = [(f'/System/Library/Fonts/Supplemental/{n}.ttf', 0) for n in [
    'Arial', 'Arial Bold', 'Arial Narrow', 'Arial Narrow Bold', 'Times New Roman', 'Times New Roman Bold',
    'Courier New', 'Courier New Bold', 'Verdana', 'Verdana Bold', 'Georgia', 'Georgia Bold', 'Tahoma',
    'Tahoma Bold', 'Trebuchet MS', 'Trebuchet MS Bold', 'Comic Sans MS']] + [
    ('/System/Library/Fonts/Helvetica.ttc', 0), ('/System/Library/Fonts/Helvetica.ttc', 1),
    ('/System/Library/Fonts/Times.ttc', 0), ('/System/Library/Fonts/Times.ttc', 1),
    ('/System/Library/Fonts/Palatino.ttc', 0), ('/System/Library/Fonts/Optima.ttc', 0),
    ('/System/Library/Fonts/Menlo.ttc', 0), ('/System/Library/Fonts/Avenir.ttc', 0)]


def render_digit(font, d):
    """Ink of one digit (uint8 alpha, tight), its bottom relative to the
    baseline and its side bearings (px)."""
    from PIL import Image, ImageDraw
    l, t, r, b = font.getbbox(d, anchor='ls')
    im = Image.new('L', (r - l + 4, b - t + 4), 0)
    ImageDraw.Draw(im).text((2 - l, 2 - t), d, fill=255, font=font, anchor='ls')
    a = np.array(im)
    ib = ink_box(a)
    left, right = ib[0] - (2 - l), ib[2] - (2 - l)  # ink relative to the glyph origin
    return a[ib[1]:ib[3], ib[0]:ib[2]], (ib[3] - 2) + t, (left, font.getlength(d) - right)


def shape_score(a, b):
    """IoU of two glyph inks after scaling b to a's box (lower = worse)."""
    b2 = cv2.resize(b, (a.shape[1], a.shape[0]), interpolation=cv2.INTER_AREA)
    A, B = a > 100, b2 > 100
    aspect = min(a.shape[1] / a.shape[0], b.shape[1] / b.shape[0]) / max(a.shape[1] / a.shape[0], b.shape[1] / b.shape[0])
    return (A & B).sum() / max(1, (A | B).sum()) * aspect


def fill_missing(prof):
    from PIL import ImageFont
    if not prof['missing']:
        return
    have = [(d, g) for d, v in prof['glyphs'].items() for g in v[:1]]
    best = None
    for path, idx in FALLBACK_FONTS:
        if not os.path.exists(path):
            continue
        font = ImageFont.truetype(path, 200, index=idx)
        score = np.mean([shape_score(g['img'], render_digit(font, d)[0]) for d, g in have])
        if best is None or score > best[0]:
            best = (score, path, idx)
    score, path, idx = best
    # Font size giving the donor's digit height; baseline from the donor's digits.
    probe = ImageFont.truetype(path, 200, index=idx)
    size = 200 * np.median([g['img'].shape[0] / render_digit(probe, d)[0].shape[0] for d, g in have])
    font = ImageFont.truetype(path, max(8, int(round(size))), index=idx)
    base = np.median([g['off'] * g['sp'] + g['img'].shape[0] / 2 - render_digit(font, d)[1] for d, g in have])
    ink = np.median([g['img'].max() for d, g in have]) / 255  # donor's ink may be grey
    for d in prof['missing']:
        a, bottom, (lsb, rsb) = render_digit(font, d)
        a = (a * ink).astype(np.uint8)
        off = (base + bottom - a.shape[0] / 2) / prof['sp']
        prof['glyphs'][d] = [{'img': a, 'off': off, 'sp': prof['sp'], 'borrowed': True,
                              'lsb': lsb / prof['sp'], 'rsb': rsb / prof['sp']}]
    prof['fallback'] = {'font': os.path.basename(path) + (f'#{idx}' if idx else ''), 'match': round(float(score), 3),
                        'digits': prof['missing']}


def glyph_sheet(prof):
    """All harvested glyphs of a donor side by side, for looking at."""
    tiles = []
    for d in '0123456789':
        for g in prof['glyphs'][d][:2]:
            im = 255 - g['img']
            tile = np.full((70, im.shape[1] + 10), 255, np.uint8)
            h = min(im.shape[0], 70)
            tile[(70 - h) // 2:(70 - h) // 2 + h, 5:5 + im.shape[1]] = im[:h]
            if g.get('borrowed'):  # fallback font: grey frame
                cv2.rectangle(tile, (1, 1), (tile.shape[1] - 2, 68), 170, 1)
            tiles.append(tile)
    return np.hstack(tiles) if tiles else np.full((70, 70), 255, np.uint8)


# ---------------------------------------------------------------------------
# Chimera pages

def draw_hline(img, x0, x1, y, t, gray):
    """Anti-aliased horizontal band of thickness t (px, float) centred at y."""
    top, bot = y - t / 2, y + t / 2
    for r in range(int(np.floor(top)), int(np.ceil(bot)) + 1):
        cov = max(0.0, min(bot, r + 1) - max(top, r))
        if cov <= 0 or r < 0 or r >= img.shape[0]:
            continue
        v = int(round(255 - cov * (255 - gray)))
        seg = img[r, x0:x1]
        np.minimum(seg, v, out=seg)


def erase_lines(img, staff, t):
    """Remove the staff's lines but keep what crosses them (bar lines, stems)."""
    for L in staff['lines']:
        y0, y1 = int(np.floor(L - t / 2)) - 1, int(np.ceil(L + t / 2)) + 1
        x0, x1 = staff['x0'] - 2, staff['x1'] + 3
        above = img[y0 - 1, x0:x1] < 160
        below = img[y1 + 1, x0:x1] < 160
        keep = above & below
        band = img[y0:y1 + 1, x0:x1]
        band[:, ~keep] = 255


def erase_glyph(img, r, sp):
    """White out a LilyPond fret number: everything inside its link box, and
    ink connected to it a little outside (the box doesn't always cover the
    whole glyph)."""
    m = int(round(0.3 * sp))
    x0, y0, x1, y1 = int(r.x0) - 1, int(r.y0) - 1, int(np.ceil(r.x1)) + 2, int(np.ceil(r.y1)) + 2
    X0, Y0 = max(0, x0 - m), max(0, y0 - m)
    win = img[Y0:y1 + m, X0:x1 + m]
    dark = (win < 200).astype(np.uint8)
    n, lab = cv2.connectedComponents(dark, connectivity=8)
    inside = np.unique(lab[y0 - Y0:y1 - Y0, x0 - X0:x1 - X0])
    win[np.isin(lab, inside[inside > 0])] = 255
    img[y0:y1, x0:x1] = 255


def chimera_page(page, meta, prof, rng):
    G, scale = render_gray(page, OUT_DPI)
    staffs = [s for s in detect_staffs(G) if s['kind'] == 'tab']
    lr = line_rows(G)
    for s in staffs:
        ts = [l['t'] for l in lr if any(abs(l['y'] - L) < 1 for L in s['lines'])]
        s['t'] = float(np.median(ts)) if ts else 1.0
    links = page.get_links()
    tab_links, rest = [], []
    for ln in links:
        m = LINK_RE.search(ln.get('uri', '') or '')
        note = meta['notes'].get(f'{m[1]}:{m[2]}') if m else None
        r = ln['from'] * scale
        cy = (r.y0 + r.y1) / 2
        st = next((s for s in staffs if s['lines'][0] - s['spacing'] / 2 < cy < s['lines'][5] + s['spacing'] / 2), None) if note else None
        if st is not None:
            si = int(np.argmin([abs(L - cy) for L in st['lines']]))
            if si + 1 == note[0]:
                tab_links.append((ln, note, st, si, r))
                continue
        rest.append(ln)

    out = G.copy()
    # Keep dead-note X marks as LilyPond drew them.
    keep_patches = []
    for ln, note, st, si, r in tab_links:
        if note[1] < 0:
            x0, y0, x1, y1 = int(r.x0) - 1, int(r.y0) - 1, int(np.ceil(r.x1)) + 1, int(np.ceil(r.y1)) + 1
            keep_patches.append((x0, y0, G[y0:y1, x0:x1].copy()))
    for st in staffs:
        erase_lines(out, st, st['t'])
    for ln, note, st, si, r in tab_links:
        if note[1] >= 0:
            erase_glyph(out, r, st['spacing'])
    new_t = {}
    for st in staffs:
        t = max(1.0, prof['thick_sp'] * st['spacing'])
        new_t[id(st)] = t
        for L in st['lines']:
            draw_hline(out, st['x0'], st['x1'] + 1, L, t, prof['line_gray'])
    for x0, y0, patch in keep_patches:
        reg = out[y0:y0 + patch.shape[0], x0:x0 + patch.shape[1]]
        np.minimum(reg, patch, out=reg)

    # Grace notes: as much smaller as LilyPond drew them.
    normal_h = {}
    for ln, note, st, si, r in tab_links:
        if note[1] >= 0 and note[3] != -1:
            normal_h.setdefault(id(st), []).append(r.height)
    new_links = []
    for ln, note, st, si, r in tab_links:
        if note[1] < 0:
            new_links.append(ln)
            continue
        small = 1.0
        if note[3] == -1 and normal_h.get(id(st)):
            small = float(np.clip(r.height / np.median(normal_h[id(st)]), 0.55, 1.0))
        parts = []
        for d in str(note[1]):
            g = rng.choice(prof['glyphs'][d])
            im = g['img']
            k = st['spacing'] / g['sp'] * small  # each glyph relative to its own donor staff
            w, h = max(1, round(im.shape[1] * k)), max(1, round(im.shape[0] * k))
            parts.append((cv2.resize(im, (w, h), interpolation=cv2.INTER_AREA), g['off'], g))
        # The font's own spacing between the digits of a two-digit number.
        gaps = [(parts[j][2]['rsb'] + parts[j + 1][2]['lsb']) * st['spacing'] * small for j in range(len(parts) - 1)]
        width = sum(p[0].shape[1] for p in parts) + sum(gaps)
        cx = (r.x0 + r.x1) / 2
        L = st['lines'][si]
        x = cx - width / 2
        boxes = []
        for j, (im, off, _) in enumerate(parts):
            h, w = im.shape
            yc = L + off * st['spacing'] * small
            bx, by = int(round(x)), int(round(yc - h / 2))
            boxes.append((bx, by, bx + w, by + h, im))
            x += w + (gaps[j] if j < len(gaps) else 0)
        X0, Y0 = min(b[0] for b in boxes), min(b[1] for b in boxes)
        X1, Y1 = max(b[2] for b in boxes), max(b[3] for b in boxes)
        if prof['whiteout']:
            pad = int(round(prof['pad_sp'] * st['spacing']))
            t = new_t[id(st)]
            out[int(np.floor(L - t / 2)) - 1:int(np.ceil(L + t / 2)) + 2, X0 - pad:X1 + pad] = 255
        for bx, by, bx1, by1, im in boxes:
            reg = out[by:by1, bx:bx1]
            np.minimum(reg, (255 - im).astype(np.uint8), out=reg)
        nl = dict(ln)
        nl['from'] = fitz.Rect(X0 - 1, Y0 - 1, X1 + 1, Y1 + 1) / scale
        new_links.append(nl)
    return out, rest + new_links, len(tab_links)


def build(donor, src_dir, names, out_dir, tag, seed):
    rng = random.Random(seed)
    made = []
    for name in names:
        meta = json.load(open(os.path.join(src_dir, name + '.json')))
        src = fitz.open(os.path.join(src_dir, name + '.pdf'))
        dst = fitz.open()
        for page in src:
            img, links, n = chimera_page(page, meta, donor, rng)
            ok, png = cv2.imencode('.png', img, [cv2.IMWRITE_PNG_COMPRESSION, 9])
            np_ = dst.new_page(width=page.rect.width, height=page.rect.height)
            np_.insert_image(np_.rect, stream=png.tobytes())
            for ln in links:
                np_.insert_link({'kind': fitz.LINK_URI, 'from': ln['from'], 'uri': ln['uri']})
        out_name = f'{name}_{tag}'
        dst.save(os.path.join(out_dir, out_name + '.pdf'), deflate=True)
        meta['style_donor'] = os.path.relpath(donor['path'])
        json.dump(meta, open(os.path.join(out_dir, out_name + '.json'), 'w'))
        shutil.copy(os.path.join(src_dir, name + '.ly'), os.path.join(out_dir, out_name + '.ly'))
        made.append(out_name)
    return made


def main():
    donors_json, lib, src_dir, out_dir = sys.argv[1:5]
    per = int(sys.argv[5]) if len(sys.argv) > 5 else 4
    seed = int(sys.argv[6]) if len(sys.argv) > 6 else 1
    os.makedirs(out_dir, exist_ok=True)
    donors = json.load(open(donors_json))['picked']
    names = sorted(f[:-4] for f in os.listdir(src_dir) if f.endswith('.pdf'))
    rng = random.Random(seed)
    rng.shuffle(names)
    manifest, summary = [], []
    for i, d in enumerate(donors):
        prof = profile_donor(os.path.join(lib, d['pdf']), d['spacing_pt'])
        fill_missing(prof)
        cv2.imwrite(os.path.join(out_dir, f'donor{i + 1}_glyphs.png'), glyph_sheet(prof))
        info = {k: v for k, v in prof.items() if k != 'glyphs'}
        info['glyph_counts'] = {k: len(v) for k, v in prof['glyphs'].items()}
        summary.append({'donor': d['pdf'], **info})
        print(f"donor {i + 1}: {d['pdf']}\n  {json.dumps({k: (round(v, 3) if isinstance(v, float) else v) for k, v in info.items() if k != 'path'})}")
        manifest += build(prof, src_dir, names[i * per:(i + 1) * per], out_dir, f'd{i + 1}', seed * 100 + i)
    json.dump(manifest, open(os.path.join(out_dir, 'manifest.json'), 'w'))
    json.dump(summary, open(os.path.join(out_dir, 'donor_profiles.json'), 'w'), indent=1)
    print(f'{len(manifest)} chimera pieces in {out_dir}')


if __name__ == '__main__':
    main()
