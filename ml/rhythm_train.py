#!/usr/bin/env python3
"""Train the rhythm net in PyTorch on the data ml/rhythm_extract.py wrote,
export it to ONNX for the app (onnxruntime-web), and check the export.

Data: ml/data/rhythm_feats/<source>/<piece>.json, bars with T events, G grid
steps (bar length x 12), the bar's status under the rules, features x
[T x F] and targets y [T] (onset on the 1/12-beat grid, -1 = unknown).
Validation: every 10th piece of each source's pairs.json (the same split the
browser version used); scores are always reported on PDMX validation bars,
so runs with different sources compare.

Usage: ml/.venv/bin/python ml/rhythm_train.py [--sources pdmx,lilypond]
                                               [--out ml/model/rhythm-net.onnx]
"""

import argparse
import glob
import json
import os
import random
import sys

import numpy as np
import torch
import torch.nn as nn

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FEATS = os.path.join(ROOT, 'ml/data/rhythm_feats')
PAIRS = {'pdmx': 'ml/data/pdmx_rhythm_all/pairs.json', 'lilypond': 'ml/data/lily_rhythm/pairs.json'}
F, GRID, CLASSES, TMAX = 19, 12, 72, 48
ARCH = [(5, 1), (5, 2), (5, 4), (3, 1)]  # (kernel, dilation) of the conv layers
WIDTH = 64


def load(source):
    order = [os.path.splitext(p['pdf'])[0] for p in json.load(open(os.path.join(ROOT, PAIRS[source])))]
    val = {name for i, name in enumerate(order) if i % 10 == 0}
    bars = []
    for path in sorted(glob.glob(os.path.join(FEATS, source, '*.json'))):
        name = os.path.splitext(os.path.basename(path))[0]
        for b in json.load(open(path))['bars']:
            bars.append({'T': b['T'], 'G': b['G'], 'status': b['status'], 'source': source, 'val': name in val,
                         'x': np.array(b['x'], np.float32).reshape(b['T'], F), 'y': np.array(b['y'], np.int64)})
    return bars


class RhythmNet(nn.Module):
    def __init__(self):
        super().__init__()
        layers, c = [], F
        for k, d in ARCH:
            layers.append(nn.Conv1d(c, WIDTH, k, dilation=d, padding=d * (k - 1) // 2))
            c = WIDTH
        self.convs = nn.ModuleList(layers)
        self.out = nn.Linear(WIDTH, CLASSES)

    def forward(self, x, mask=None):  # x [B, T, F], mask [B, T, 1]
        h = x.transpose(1, 2)
        for conv in self.convs:
            h = torch.relu(conv(h))
            if mask is not None:  # padded steps stay zero, as beyond the bar in the app
                h = h * mask.transpose(1, 2)
        return self.out(h.transpose(1, 2))


def batch(bars):
    B = len(bars)
    x = np.zeros((B, TMAX, F), np.float32)
    m = np.zeros((B, TMAX, 1), np.float32)
    y = np.full((B, TMAX), -100, np.int64)  # -100: ignored by the loss
    pen = np.zeros((B, 1, CLASSES), np.float32)
    for i, b in enumerate(bars):
        x[i, : b['T']] = b['x']
        m[i, : b['T']] = 1
        y[i, : b['T']] = np.where(b['y'] >= 0, b['y'], -100)
        pen[i, 0, b['G']:] = -1e4  # onsets must lie inside the bar
    return torch.from_numpy(x), torch.from_numpy(m), torch.from_numpy(y), torch.from_numpy(pen)


def decode(logits, G):
    """Strictly rising onsets below G with the highest total log-softmax (as decodeOnsets in app.js)."""
    T = logits.shape[0]
    if T > G:
        return None
    z = logits[:, :G]
    lp = z - z.max(1, keepdims=True)
    lp = lp - np.log(np.exp(lp).sum(1, keepdims=True))
    best = np.full((T, G), -np.inf)
    frm = np.zeros((T, G), np.int64)
    best[0] = lp[0]
    for t in range(1, T):
        run, arg = -np.inf, -1
        for g in range(1, G):
            if best[t - 1, g - 1] > run:
                run, arg = best[t - 1, g - 1], g - 1
            if run > -np.inf:
                best[t, g] = run + lp[t, g]
                frm[t, g] = arg
    g = int(np.argmax(best[T - 1]))
    out = [0] * T
    for t in range(T - 1, -1, -1):
        out[t] = g
        g = frm[t, g]
    return out


def evaluate(model, bars):
    model.eval()
    tally = {}
    with torch.no_grad():
        for i in range(0, len(bars), 256):
            chunk = bars[i:i + 256]
            x, m, _, _ = batch(chunk)
            logits = model(x, m).numpy()
            for b, lg in zip(chunk, logits):
                on = decode(lg[: b['T']], b['G'])
                k = tally.setdefault(b['status'], [0, 0, 0])
                for t in range(b['T']):
                    if b['y'][t] < 0:
                        continue
                    k[0] += 1
                    k[1] += on is not None and on[t] == b['y'][t]
                    k[2] += round(float(b['x'][t, 6]) * b['G']) == b['y'][t]  # the rules' onset
    model.train()
    return tally


def report(tally):
    n = sum(v[0] for v in tally.values())
    net = sum(v[1] for v in tally.values())
    rules = sum(v[2] for v in tally.values())
    lines = [f'onsets right: net {100 * net / n:.1f}%, rules {100 * rules / n:.1f}% ({n} events)']
    for k, (c, a, r) in sorted(tally.items()):
        lines.append(f'  {k:10} net {100 * a / c:5.1f}%  rules {100 * r / c:5.1f}%  ({c})')
    return '\n'.join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sources', default='pdmx,lilypond')
    ap.add_argument('--out', default=os.path.join(ROOT, 'ml/model/rhythm-net.onnx'))
    ap.add_argument('--epochs', type=int, default=40)
    ap.add_argument('--seed', type=int, default=1)
    a = ap.parse_args()
    torch.manual_seed(a.seed)
    random.seed(a.seed)

    data = {s: load(s) for s in ['pdmx', 'lilypond']}
    use = a.sources.split(',')
    train = [b for s in use for b in data[s] if not b['val']]
    val = [b for b in data['pdmx'] if b['val']]
    print(f'training on {" + ".join(use)}: {len(train)} bars; validation {len(val)} PDMX bars'
          f' (also available: {", ".join(f"{s} {len(v)}" for s, v in data.items())})', flush=True)

    model = RhythmNet()
    opt = torch.optim.Adam(model.parameters(), lr=2e-3)
    sched = torch.optim.lr_scheduler.MultiStepLR(opt, [int(a.epochs * 0.65)], 0.25)
    lossf = nn.CrossEntropyLoss(ignore_index=-100)
    for ep in range(a.epochs):
        random.shuffle(train)
        total, nb = 0.0, 0
        for i in range(0, len(train) - 63, 64):
            x, m, y, pen = batch(train[i:i + 64])
            logits = model(x, m) + pen
            loss = lossf(logits.reshape(-1, CLASSES), y.reshape(-1))
            opt.zero_grad()
            loss.backward()
            opt.step()
            total += loss.item()
            nb += 1
        sched.step()
        if ep % 10 == 9 or ep == a.epochs - 1:
            print(f'epoch {ep + 1}: loss {total / nb:.4f}\n{report(evaluate(model, val))}', flush=True)

    # ONNX: one bar at a time, any number of events.
    model.eval()
    dummy = torch.from_numpy(val[0]['x'][None])
    torch.onnx.export(model, (dummy,), a.out, input_names=['x'], output_names=['logits'],
                      dynamic_axes={'x': {1: 'T'}, 'logits': {1: 'T'}}, opset_version=17, dynamo=False)
    import onnxruntime as ort
    sess = ort.InferenceSession(a.out)
    diff = 0.0
    with torch.no_grad():
        for b in val[:50]:
            ref = model(torch.from_numpy(b['x'][None])).numpy()
            got = sess.run(None, {'x': b['x'][None]})[0]
            diff = max(diff, float(np.abs(ref - got).max()))
    print(f'saved {os.path.relpath(a.out, ROOT)} ({os.path.getsize(a.out) / 1024:.0f} KB); onnxruntime vs PyTorch: max difference {diff:.2e}')


if __name__ == '__main__':
    sys.exit(main())
