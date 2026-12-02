#!/usr/bin/env python3
"""Train the onset net on DATA/onset/*.npz (ml/onset_data.py), export ONNX for
the app (onnxruntime-web) and check the export.

The net reads the band features (ml/onset_features.py) and gives, per frame:
  on [T, P_N]  a note of this pitch starts here
  fr [T, P_N]  a note of this pitch sounds
  g  [T, 1]    some note starts here
Squeaks, thumps, percussive hits and other noises are not notes.

Architecture: three 2-D convolutions over (band, frame) — the first two see
one frame ahead each, so the net looks 2 frames (23 ms) ahead — with pooling
over bands, then causal dilated 1-D convolutions over frames (about 0.4 s of
history), three 1x1 heads. Input gain is varied in training (-30..+20 dB), as
the microphone level is unknown.

Usage: ml/.venv/bin/python ml/onset_train.py [--steps 20000] [--out ml/model/onset-net.onnx]
"""

import argparse
import glob
import json
import os
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import onset_data as od  # noqa: E402
import onset_features as of  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CROP = 256
LOOKAHEAD = 2


class OnsetNet(nn.Module):
    def __init__(self, w=192):
        super().__init__()
        self.c1 = nn.Conv2d(1, 16, (5, 3), padding=(2, 0))
        self.c2 = nn.Conv2d(16, 16, (5, 3), padding=(2, 0))
        self.c3 = nn.Conv2d(16, 32, (5, 3), padding=(2, 0))
        fq = of.FB_N // 4
        self.proj = nn.Conv1d(32 * fq, w, 1)
        self.dil = nn.ModuleList([nn.Conv1d(w, w, 3, dilation=d) for d in (1, 2, 4, 8)])
        self.on = nn.Conv1d(w, od.P_N, 1)
        self.fr = nn.Conv1d(w, od.P_N, 1)
        self.g = nn.Conv1d(w, 1, 1)

    def logits(self, x):
        """x [B, T, FB_N] -> logits on, fr [B, T, P_N], g [B, T, 1]; frame t
        uses input frames up to t + LOOKAHEAD."""
        h = (x / 4 - 1).transpose(1, 2).unsqueeze(1)  # [B, 1, F, T]
        h = F.relu(self.c1(F.pad(h, (1, 1))))  # one frame each side
        h = F.relu(self.c2(F.pad(h, (1, 1))))
        h = F.max_pool2d(h, (2, 1))
        h = F.relu(self.c3(F.pad(h, (2, 0))))  # causal
        h = F.max_pool2d(h, (2, 1))
        h = F.relu(self.proj(h.flatten(1, 2)))  # [B, w, T]
        for conv in self.dil:
            d = conv.dilation[0]
            h = h + F.relu(conv(F.pad(h, (2 * d, 0))))
        return self.on(h).transpose(1, 2), self.fr(h).transpose(1, 2), self.g(h).transpose(1, 2)

    def forward(self, x):
        """Probabilities on, fr, g (what the app gets)."""
        return tuple(torch.sigmoid(v) for v in self.logits(x))


def load_takes():
    takes = []
    for path in sorted(glob.glob(os.path.join(ROOT, 'ml/data/play/onset/*.npz'))):
        d = np.load(path)
        meta = json.loads(str(d['meta']))
        T = len(d['x'])
        on = np.zeros((T, od.P_N), np.float16)
        for k, p in d['on']:
            on[k, p] = 1.0
            for kk in (k - 1, k + 1):  # a frame off is half right
                if 0 <= kk < T:
                    on[kk, p] = max(on[kk, p], 0.5)
        fr = np.zeros((T, od.P_N), np.uint8)
        for p, k0, k1 in d['fr']:
            fr[k0:k1, p] = 1
        takes.append({'x': d['x'], 'on': on, 'fr': fr, 'onsets': d['on'], 'val': od.is_val(meta['set'] + '/' + meta['piece']), **meta})
    return takes


def batch(takes, n, rng, device):
    xs, ons, frs = [], [], []
    for _ in range(n):
        t = takes[rng.integers(len(takes))]
        T = len(t['x'])
        s = rng.integers(0, max(1, T - CROP))
        x = t['x'][s: s + CROP].astype(np.float32)
        gain = 10 ** rng.uniform(-1.5, 1.0)  # -30..+20 dB
        x = np.log1p(gain * np.expm1(x))
        pad = CROP - len(x)
        xs.append(np.pad(x, ((0, pad), (0, 0))))
        ons.append(np.pad(t['on'][s: s + CROP], ((0, pad), (0, 0))).astype(np.float32))
        frs.append(np.pad(t['fr'][s: s + CROP], ((0, pad), (0, 0))).astype(np.float32))
    f = lambda a: torch.from_numpy(np.stack(a)).to(device)
    return f(xs), f(ons), f(frs)


def peaks(p, thr):
    """Frames where p is a local maximum above thr."""
    return np.where((p[1:-1] > thr) & (p[1:-1] >= p[:-2]) & (p[1:-1] > p[2:]))[0] + 1


@torch.no_grad()
def evaluate(model, takes, device, thr=0.5, tol=2):
    """Onset F1 over the held-out takes: any onset (g) and pitched onsets (on),
    within +-tol frames."""
    model.eval()
    tp = fp = fn = ptp = pfp = pfn = 0
    for t in takes:
        x = torch.from_numpy(t['x'].astype(np.float32))[None].to(device)
        on, _, g = (v[0].cpu().numpy() for v in model(x))
        truth = np.unique(t['onsets'][:, 0])
        det = peaks(g[:, 0], thr)
        used = set()
        for k in det:
            m = [j for j in truth if abs(j - k) <= tol and j not in used]
            if m:
                used.add(m[0])
                tp += 1
            else:
                fp += 1
        fn += len(truth) - len(used)
        # Pitched: a detected (frame, pitch) with on > thr at a peak.
        tset = {(int(k), int(p)) for k, p in t['onsets']}
        found = set()
        for p in range(od.P_N):
            for k in peaks(on[:, p], thr):
                hit = next(((kk, p) for kk in range(k - tol, k + tol + 1) if (kk, p) in tset and (kk, p) not in found), None)
                if hit:
                    found.add(hit)
                    ptp += 1
                else:
                    pfp += 1
        pfn += len(tset) - len(found)
    model.train()
    f1 = lambda a, b, c: 2 * a / max(1, 2 * a + b + c)
    return {'onsetF1': f1(tp, fp, fn), 'onsetP': tp / max(1, tp + fp), 'onsetR': tp / max(1, tp + fn),
            'noteF1': f1(ptp, pfp, pfn), 'noteP': ptp / max(1, ptp + pfp), 'noteR': ptp / max(1, ptp + pfn)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--steps', type=int, default=20000)
    ap.add_argument('--batch', type=int, default=32)
    ap.add_argument('--lr', type=float, default=1e-3)
    ap.add_argument('--out', default=os.path.join(ROOT, 'ml/model/onset-net.onnx'))
    a = ap.parse_args()
    device = 'mps' if torch.backends.mps.is_available() else 'cpu'
    torch.manual_seed(0)
    rng = np.random.default_rng(0)
    takes = load_takes()
    train = [t for t in takes if not t['val']]
    val = [t for t in takes if t['val']]
    print(f'{len(train)} training takes, {len(val)} held out; {sum(len(t["x"]) for t in train) / 86 / 3600:.1f} h of training audio', flush=True)
    model = OnsetNet().to(device)
    print(f'{sum(p.numel() for p in model.parameters()) / 1e3:.0f}k parameters', flush=True)
    opt = torch.optim.Adam(model.parameters(), lr=a.lr)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=a.lr, total_steps=a.steps, pct_start=0.05)
    pw = torch.tensor(5.0, device=device)
    t0, best = time.time(), None
    for step in range(1, a.steps + 1):
        x, on, fr = batch(train, a.batch, rng, device)
        lo, lf, lg = model.logits(x)
        g = on.max(dim=2, keepdim=True).values
        loss = (F.binary_cross_entropy_with_logits(lo, on, pos_weight=pw)
                + 0.5 * F.binary_cross_entropy_with_logits(lf, fr)
                + F.binary_cross_entropy_with_logits(lg, g, pos_weight=pw))
        opt.zero_grad()
        loss.backward()
        opt.step()
        sched.step()
        if step % 500 == 0:
            print(f'step {step}: loss {loss.item():.4f} ({(time.time() - t0) / 60:.1f} min)', flush=True)
        if step % 5000 == 0 or step == a.steps:
            m = evaluate(model, val[:60], device)
            print('  held out:', {k: round(v, 3) for k, v in m.items()}, flush=True)
    m = evaluate(model, val, device)
    print('final, all held-out takes:', {k: round(v, 3) for k, v in m.items()}, flush=True)

    # Export (CPU) and check against onnxruntime.
    model = model.cpu().eval()
    x = torch.from_numpy(val[0]['x'][:600].astype(np.float32))[None]
    torch.onnx.export(model, x, a.out, input_names=['x'], output_names=['on', 'fr', 'g'],
                      dynamic_axes={'x': {1: 'T'}, 'on': {1: 'T'}, 'fr': {1: 'T'}, 'g': {1: 'T'}}, opset_version=17)
    import onnxruntime as ort
    sess = ort.InferenceSession(a.out)
    o = sess.run(None, {'x': x.numpy()})
    with torch.no_grad():
        ref = [v.numpy() for v in model(x)]
    print(f'exported {a.out} ({os.path.getsize(a.out) / 1e6:.1f} MB); max |onnx - torch| {max(np.abs(p - q).max() for p, q in zip(o, ref)):.2e}')
    json.dump({'final': m, 'steps': a.steps, 'train_takes': len(train), 'val_takes': len(val)},
              open(os.path.splitext(a.out)[0] + '.json', 'w'), indent=1)


if __name__ == '__main__':
    sys.exit(main())
