"""Shared helpers for the style-transfer experiment (style_survey.py, style_chimera.py)."""

import cv2
import fitz
import numpy as np


def render_gray(page, dpi, clip=None):
    """Page as a grayscale uint8 array, plus pixels per PDF point."""
    scale = dpi / 72
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csGRAY, alpha=False, clip=clip)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width).copy(), scale


def line_rows(gray, min_frac=0.25, thresh=200):
    """Long horizontal lines: [{'y': centre, 't': thickness, 'x0', 'x1'}]."""
    h, w = gray.shape
    dark = (gray < thresh).astype(np.uint8)
    # Runs of at least 3 % of the width (digits with white-out cut the lines
    # into pieces), adding up to min_frac of the width.
    seg = max(8, int(w * 0.03))
    long_ = cv2.morphologyEx(dark, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (seg, 1)))
    rows = long_.sum(1)
    k = int(w * min_frac)
    out, y = [], 0
    while y < h:
        if rows[y] >= k:
            y0 = y
            while y < h and rows[y] >= k:
                y += 1
            band = long_[y0:y].any(0)
            xs = np.flatnonzero(band)
            out.append({'y': (y0 + y - 1) / 2, 't': y - y0, 'x0': int(xs[0]), 'x1': int(xs[-1])})
        y += 1
    return out


def detect_staffs(gray):
    """Groups of evenly spaced long lines: 6 -> 'tab', 5 -> 'notation'."""
    lines = line_rows(gray)
    h, w = gray.shape
    staffs, i = [], 0
    while i < len(lines):
        chain = [lines[i]]
        j = i + 1
        while j < len(lines) and len(chain) < 6:
            gap = lines[j]['y'] - chain[-1]['y']
            ref = chain[1]['y'] - chain[0]['y'] if len(chain) > 1 else gap
            overlap = min(lines[j]['x1'], chain[0]['x1']) - max(lines[j]['x0'], chain[0]['x0'])
            if gap < 2 or gap > h * 0.04 or abs(gap - ref) > max(1.5, 0.15 * ref) or overlap < 0.5 * (chain[0]['x1'] - chain[0]['x0']):
                break
            chain.append(lines[j])
            j += 1
        if len(chain) >= 5:
            if len(chain) == 6:
                kind = 'tab'
            else:
                kind = 'notation'
            ys = [c['y'] for c in chain]
            staffs.append({'kind': kind, 'lines': ys, 'spacing': (ys[-1] - ys[0]) / (len(ys) - 1),
                           'thick': float(np.median([c['t'] for c in chain])),
                           'x0': int(np.median([c['x0'] for c in chain])), 'x1': int(np.median([c['x1'] for c in chain]))})
            i = j
        else:
            i += 1
    return staffs
