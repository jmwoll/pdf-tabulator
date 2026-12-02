#!/usr/bin/env python3
"""How real are the simulated takes? For every real recording that
ml/play_real.py has labelled, simulated takes of the same piece (the same
extracted score, at the real recording's tempo and tuning) are rendered with
ml/play_render.py and the app's follower runs on both. Compared per piece and
overall:

  unmatched   share of the onsets the follower detects that its final
              alignment matches to no score event (noise, squeaks, notes the
              score doesn't have, ...)
  onsets/ev   onsets detected per score event played
  within 1    share of the time the caret is within a beat of the truth
              (real: where the truth is trusted, as in play_real.py)

The aim is simulated takes that look like the real ones on these numbers, so
the simulated benchmark (and later the training data) means something.

Usage: ml/.venv/bin/python ml/play_calibrate.py [--level natural] [--takes 3] [--tag NAME]
"""

import argparse
import hashlib
import json
import os
import sys
import threading

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import play_bench as pb  # noqa: E402
import play_real as R  # noqa: E402
import play_render as pr  # noqa: E402

ROOT = pb.ROOT
CAL = os.path.join(pb.DATA, 'calib')


def events_between(score, b0, b1):
    beats = np.unique(np.round([n[0] for n in score['notes']], 6))
    return int(((beats >= b0 - 1e-6) & (beats <= b1 + 1e-6)).sum())


def render_take(name, score, lab, level, k, out):
    seed = int(hashlib.md5(f'calib/{name}/{level}/{k}'.encode()).hexdigest()[:8], 16)
    rng = np.random.default_rng(seed)
    lv = dict(pr.vary(pr.LEVELS[level], rng), shift=0.0)  # the real recording's tuning, below
    secs = min(150.0, lab['end'] - lab['start'] + 5)
    perf = pr.perform(score, lv, rng, secs, bpm=lab['tempo'] * rng.uniform(0.95, 1.05), shift=lab['shift'])
    audio, _, _ = pr.render(perf, lv, rng)
    pr.write_wav(out + '.wav', audio)
    segs = perf['segments']
    sim = {'segments': segs, 'events': score['events'], 'pdf': lab['pdf'], 'tempo': lab['tempo'],
           'played': events_between(score, min(s[0][1] for s in segs), max(s[-1][1] for s in segs))}
    json.dump(sim, open(out + '.json', 'w'))
    return sim


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--level', default='natural')
    ap.add_argument('--takes', type=int, default=3)
    ap.add_argument('--tag', default='')
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--set', default='', help='level overrides as JSON, e.g. {"room": [0.3, 0.8]}')
    ap.add_argument('--only', default='', help='recording kind: take or video')
    a = ap.parse_args()
    tag = a.tag or a.level
    os.makedirs(os.path.join(CAL, tag), exist_ok=True)
    items = [m for m in json.load(open(os.path.join(R.REAL, 'manifest.json')))
             if os.path.exists(os.path.join(R.REAL, m['name'] + '.label.json')) and m['name'] != 'so_sick_edit'
             and (not a.only or m['kind'] == a.only)]
    if a.set:
        pr.LEVELS[a.level] = dict(pr.LEVELS[a.level], **{k: tuple(v) if isinstance(v, list) else v for k, v in json.loads(a.set).items()})

    # Simulated takes of the same pieces.
    jobs = []
    for m in items:
        lab = json.load(open(os.path.join(R.REAL, m['name'] + '.label.json')))
        score = json.load(open(os.path.join(R.REAL, m['name'] + '.score.json')))
        for k in range(a.takes):
            out = os.path.join(CAL, tag, f"{m['name']}__{k}")
            if not os.path.exists(out + '.json'):
                render_take(m['name'], score, lab, a.level, k, out)
            jobs.append(('sim', m, lab, out))
        jobs.append(('real', m, lab, None))

    # The follower on real and simulated takes (real ones cached: the
    # follower doesn't change here).
    real_cache = os.path.join(CAL, 'real.json')
    cache = json.load(open(real_cache)) if os.path.exists(real_cache) else {}
    rows, lock = [], threading.Lock()

    def fn(page, job):
        kind, m, lab, out = job
        name = m['name']
        if kind == 'real' and name in cache:
            res = cache[name]
        else:
            wav = '/' + os.path.relpath((out or os.path.join(R.REAL, name)) + '.wav', ROOT)
            bpm = 5 * round(lab['tempo'] / 5)
            tr = page.evaluate('([p, w, o]) => followTake(p, w, o)', ['/' + m['pdf'], wav, {'bpm': bpm}])
            score = json.load(open(os.path.join(R.REAL, name + '.score.json')))
            if kind == 'real':
                rev = R.reviewed(name, lab)
                truth, valid = rev if rev else (lab, R.trusted(lab))
                kn = truth['segments'][0]
                played = events_between(score, kn[0][1], kn[-1][1])
            else:
                truth, valid = json.load(open(out + '.json')), None
                played = truth['played']
            met = pb.metrics(truth, tr, valid)
            res = {'within1': met['within1'], 'lost4': met['lost4'], 'onsets': tr['onsets'], 'matches': tr['matches'], 'played': played}
            if kind == 'real':
                with lock:
                    cache[name] = res
        with lock:
            rows.append(dict(res, kind=kind, name=name, recording=m['kind']))
        return f"{kind} {name}"

    pb.run_pool(jobs, fn, a.workers)
    json.dump(cache, open(real_cache, 'w'))

    unmatched = lambda r: 1 - r['matches'] / max(1, r['onsets'])
    per_ev = lambda r: r['onsets'] / max(1, r['played'])
    print(f"\n{'recording':<24}{'unmatched real/sim':>20}{'onsets/ev real/sim':>20}{'within 1 real/sim':>20}")
    agg = {'real': [], 'sim': []}
    for m in items:
        rr = [r for r in rows if r['name'] == m['name'] and r['kind'] == 'real']
        ss = [r for r in rows if r['name'] == m['name'] and r['kind'] == 'sim']
        if not rr or not ss:
            continue
        r = rr[0]
        agg['real'].append(r)
        agg['sim'] += ss
        print(f"{m['name']:<24}{unmatched(r):>11.0%} /{np.mean([unmatched(x) for x in ss]):>4.0%}"
              f"{per_ev(r):>13.2f} /{np.mean([per_ev(x) for x in ss]):>5.2f}"
              f"{r['within1']:>13.0%} /{np.mean([x['within1'] for x in ss]):>4.0%}")
    for kind in ('take', 'video'):
        rs = [r for r in agg['real'] if r['recording'] == kind]
        ss = [r for r in agg['sim'] if r['recording'] == kind]
        if rs:
            print(f"{'mean, ' + kind + 's':<24}{np.mean([unmatched(x) for x in rs]):>11.0%} /{np.mean([unmatched(x) for x in ss]):>4.0%}"
                  f"{np.mean([per_ev(x) for x in rs]):>13.2f} /{np.mean([per_ev(x) for x in ss]):>5.2f}"
                  f"{np.mean([x['within1'] for x in rs]):>13.0%} /{np.mean([x['within1'] for x in ss]):>4.0%}")
    json.dump(rows, open(os.path.join(CAL, f'{tag}.json'), 'w'), indent=1)


if __name__ == '__main__':
    sys.exit(main())
