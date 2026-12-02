#!/usr/bin/env python3
"""Pick random style donors from the local tab library.

Walks the library PDFs in a seeded random order and keeps the first N that
are suitable donors:
  - not part of a validation pair (additional_guitar_lib/pairs.json), so no
    style from the validation set leaks into training data;
  - a page with at least two TAB staffs (six evenly spaced long lines);
  - not the same style (fret font, staff size) as an earlier pick;
  - fret numbers whose digit values can be read without guessing: digit-only
    text items centred on a tab line (vector PDFs). Scans and outlined text
    are reported but skipped for now (their glyphs would need labelling).

Usage: python ml/style_survey.py LIB_DIR OUT_JSON [N] [SEED]
Needs PyMuPDF, numpy, opencv (not part of the app).
"""

import json
import os
import random
import sys

import fitz
import numpy as np

from style_common import detect_staffs, render_gray


def digit_spans(page):
    """Digit-only text items with their boxes, font and size."""
    out = []
    for b in page.get_text('rawdict')['blocks']:
        for l in b.get('lines', []):
            if abs(l['dir'][1]) > 0.01:
                continue
            for s in l['spans']:
                txt = ''.join(c['c'] for c in s['chars']).strip()
                if txt and txt.isdigit() and len(txt) <= 2:
                    out.append({'text': txt, 'bbox': s['bbox'], 'font': s['font'], 'size': s['size'],
                                'chars': [(c['c'], c['bbox']) for c in s['chars'] if c['c'].strip()]})
    return out


def assess(path, dpi=150):
    doc = fitz.open(path)
    best = None
    for pno in range(min(doc.page_count, 6)):
        page = doc[pno]
        gray, scale = render_gray(page, dpi)
        tabs = [s for s in detect_staffs(gray) if s['kind'] == 'tab']
        if len(tabs) < 2:
            continue
        spans = digit_spans(page)
        on_line, fonts = 0, {}
        for sp in spans:
            cy = (sp['bbox'][1] + sp['bbox'][3]) / 2 * scale
            for t in tabs:
                d = min(abs(cy - L) for L in t['lines'])
                if d < t['spacing'] * 0.3 and t['lines'][0] - t['spacing'] < cy < t['lines'][5] + t['spacing']:
                    on_line += 1
                    f = sp['font'].split('+')[-1]
                    fonts[f] = fonts.get(f, 0) + 1
                    break
        has_images = bool(page.get_images())
        cand = {'page': pno, 'tabs': len(tabs), 'fret_text': on_line, 'images': has_images,
                'fret_font': max(fonts, key=fonts.get) if fonts else None,
                'spacing_pt': float(np.median([t['spacing'] for t in tabs]) / scale)}
        if best is None or (cand['fret_text'], cand['tabs']) > (best['fret_text'], best['tabs']):
            best = cand
    return best


def main():
    lib, out_path = sys.argv[1], sys.argv[2]
    n = int(sys.argv[3]) if len(sys.argv) > 3 else 5
    seed = int(sys.argv[4]) if len(sys.argv) > 4 else 1
    pairs = json.load(open(os.path.join(lib, 'pairs.json')))
    held = {os.path.normpath(os.path.join(p['dir'], f)) for p in pairs for f in p['pdfs']}
    pdfs = sorted(os.path.relpath(os.path.join(d, f), lib) for d, _, fs in os.walk(lib) for f in fs if f.lower().endswith('.pdf'))
    random.Random(seed).shuffle(pdfs)
    picked, log, seen = [], [], set()
    for rel in pdfs:
        if len(picked) >= n:
            break
        if os.path.normpath(rel) in held:
            log.append((rel, 'validation pair'))
            continue
        try:
            a = assess(os.path.join(lib, rel))
        except Exception as e:  # broken / encrypted PDFs
            log.append((rel, f'error: {e}'))
            continue
        if a is None:
            log.append((rel, 'no page with 2+ tab staffs'))
        elif a['fret_text'] < 20:
            log.append((rel, f"tab found but frets not readable as text ({a['fret_text']} digit items; images={a['images']})"))
        elif (a['fret_font'], round(a['spacing_pt'])) in seen:
            log.append((rel, f"same style as an earlier pick ({a['fret_font']}, spacing {a['spacing_pt']:.1f} pt)"))
        else:
            seen.add((a['fret_font'], round(a['spacing_pt'])))
            log.append((rel, f"picked: page {a['page']}, {a['tabs']} tab staffs, {a['fret_text']} fret digits, {a['fret_font']}"))
            picked.append({'pdf': rel, **a})
    for rel, why in log:
        print(f'{why:90s} {rel}')
    json.dump({'seed': seed, 'picked': picked, 'log': log}, open(out_path, 'w'), indent=1)


if __name__ == '__main__':
    main()
