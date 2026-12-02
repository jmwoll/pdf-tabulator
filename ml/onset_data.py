#!/usr/bin/env python3
"""Training data for the onset net: simulated takes (ml/play_render.py) of the
training pieces (play_bench.py sets pdmx_train, lily_train, lily2: none of them
in the benchmark), stored as the net's input (ml/onset_features.py) and labels
instead of audio.

Per take, DATA/onset/<set>__<name>__<k>.npz:
  x      [T, FB_N] float16  band features
  on     [n, 2] int32       (frame, pitch) where a note starts (the frame
                            nearest its onset); pitch = sounding MIDI - P_LO
  fr     [m, 3] int32       (pitch, first frame, end frame) while a note sounds
                            (at most 2 s: a ringing note fades)
  soft   [n] bool           the onset had no pick attack (hammer-on, slide)
Squeaks, thumps, buzz, percussive hits and sympathetic strings are in the audio
but not in the labels: the net should not take them for notes.

Levels per take: clean 15 %, natural 55 %, hard 30 %; up to 90 s each.
Validation: pieces whose name hashes to 0 mod 10.

Usage: ml/.venv/bin/python ml/onset_data.py [--takes 2] [--workers 8]
"""

import argparse
import glob
import hashlib
import json
import os
import sys
from multiprocessing import Pool

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import onset_features as of  # noqa: E402
import play_render as pr  # noqa: E402

DATA = os.path.join(pr.DATA, 'onset')
SETS = ['pdmx_train', 'lily_train', 'lily2']
P_LO, P_N = 36, 60  # pitches MIDI 36..95
FR_MAX = 2.0


def is_val(name):
    return int(hashlib.md5(name.encode()).hexdigest()[:8], 16) % 10 == 0


def labels(sounding, times):
    on, soft, fr = [], [], []
    for t, m, e, s in sounding:
        p = int(round(m)) - P_LO
        if not 0 <= p < P_N or t < 0:
            continue
        k = int(np.argmin(np.abs(times - t)))
        on.append((k, p))
        soft.append(bool(s))
        k1 = int(np.searchsorted(times, min(e, t + FR_MAX)))
        fr.append((p, k, max(k + 1, k1)))
    return (np.array(on, np.int32).reshape(-1, 2), np.array(soft, bool), np.array(fr, np.int32).reshape(-1, 3))


def job(args):
    path, set_name, k = args
    name = os.path.splitext(os.path.basename(path))[0]
    out = os.path.join(DATA, f'{set_name}__{name}__{k}.npz')
    if os.path.exists(out):
        return None
    score = json.load(open(path))
    seed = int(hashlib.md5(f'onset/{set_name}/{name}/{k}'.encode()).hexdigest()[:8], 16)
    rng = np.random.default_rng(seed)
    level = rng.choice(['clean', 'natural', 'hard'], p=[0.15, 0.55, 0.30])
    lv = pr.vary(pr.LEVELS[level], rng) if level != 'clean' else pr.LEVELS[level]
    perf = pr.perform(score, lv, rng, 90.0)
    audio, _, _ = pr.render(perf, lv, rng)
    with np.errstate(all='ignore'):
        x, times = of.features(audio.astype(np.float32))
    on, soft, fr = labels(perf['sounding'], times)
    np.savez_compressed(out + '.tmp.npz', x=x.astype(np.float16), on=on, soft=soft, fr=fr,
                        meta=json.dumps({'level': str(level), 'set': set_name, 'piece': name, 'messy': lv.get('messy', 1.0)}))
    os.replace(out + '.tmp.npz', out)
    return f'{set_name}/{name} {level}: {len(x)} frames, {len(on)} onsets'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--takes', type=int, default=2)
    ap.add_argument('--workers', type=int, default=8)
    ap.add_argument('--limit', type=int, default=0)
    a = ap.parse_args()
    os.makedirs(DATA, exist_ok=True)
    jobs = []
    for s in SETS:
        paths = sorted(glob.glob(os.path.join(pr.DATA, 'scores', s, '*.json')))
        paths = [p for p in paths if json.load(open(p)).get('events', 0) >= 8][: a.limit or None]
        jobs += [(p, s, k) for p in paths for k in range(a.takes)]
    print(f'{len(jobs)} takes', flush=True)
    with Pool(a.workers) as pool:
        for i, msg in enumerate(pool.imap_unordered(job, jobs), 1):
            if msg and i % 50 == 0:
                print(f'[{i}/{len(jobs)}] {msg}', flush=True)


if __name__ == '__main__':
    sys.exit(main())
