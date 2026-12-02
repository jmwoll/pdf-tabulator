#!/usr/bin/env python3
"""Play-along benchmark, headless: runs the app (app.js) in Chrome via Playwright.

  scores  extracts the score of every PDF in the chosen sets, as the play-along
          sees it (ml/follow_data.js dumpScore), into DATA/scores/<set>/<name>.json.
          ml/play_render.py then renders simulated takes from these scores.
  bench   runs the app's follower (createFollower, via followOffline) on every
          rendered take (DATA/takes/*.json + .wav) and compares the caret with
          the take's true position; writes DATA/bench-<tag>.tsv and prints a
          summary per set and level.

Because the takes are rendered from the extracted score itself, the true
position is exact in the follower's own beats: this measures the follower,
not the extraction.

Usage:
  ml/.venv/bin/python ml/play_bench.py scores [--sets example,test,pdmx_val,lily,pdmx] [--limit N]
  ml/.venv/bin/python ml/play_bench.py bench [--tag NAME] [--limit N] [--match SUBSTR]
"""

import argparse
import functools
import glob
import http.server
import json
import os
import random
import sys
import threading
import time

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'ml/data/play')


def pdfs_of(name, limit):
    """PDFs of a set, as paths relative to ROOT."""
    rel = lambda p: os.path.relpath(p, ROOT)
    if name == 'example':
        out = sorted(glob.glob(os.path.join(ROOT, 'example_tabs/*.pdf')))
    elif name == 'test':
        out = sorted(glob.glob(os.path.join(ROOT, 'test/*.pdf')) + glob.glob(os.path.join(ROOT, 'test/lib/*.pdf'))
                     + glob.glob(os.path.join(ROOT, 'test/blues_take3/*.pdf')) + glob.glob(os.path.join(ROOT, 'test/pdf_to_midi/*.pdf')))
    elif name == 'pdmx_val':
        out = [os.path.join(ROOT, 'ml/data/pdmx_val', p['dir'], f) for p in json.load(open(os.path.join(ROOT, 'ml/data/pdmx_val/pairs.json'))) for f in p['pdfs']]
    elif name == 'pdmx':
        pairs = json.load(open(os.path.join(ROOT, 'ml/data/pdmx_rhythm_all/pairs.json')))
        out = [os.path.join(ROOT, 'ml/data/pdmx_rhythm_all', p['pdf']) for p in pairs]
        random.Random(1).shuffle(out)
    elif name == 'lily':
        out = sorted(glob.glob(os.path.join(ROOT, 'ml/data/pieces/*.pdf')))
        random.Random(1).shuffle(out)
    # Training sets (ml/onset_data.py): everything the benchmark doesn't use.
    elif name in ('pdmx_train', 'lily_train'):
        return pdfs_of(name[:-6], 0)[80:]
    elif name == 'lily2':
        out = sorted(glob.glob(os.path.join(ROOT, 'ml/data/lily_rhythm/*.pdf')))
    else:
        raise SystemExit(f'unknown set {name}')
    return [rel(p) for p in out[: limit or None]]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT))
    srv.daemon_threads = True  # open keep-alive connections must not keep the process alive
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]


def run_pool(jobs, fn, workers):
    """fn(page, job) -> message; one fresh page per job, `workers` browsers."""
    from playwright.sync_api import sync_playwright

    port = serve()
    lock, done, t0 = threading.Lock(), [0], time.time()
    todo = list(jobs)

    def worker():
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel='chrome', headless=True)
            ctx = browser.new_context()
            while True:
                with lock:
                    if not todo:
                        break
                    job = todo.pop(0)
                page = ctx.new_page()
                try:
                    page.goto(f'http://127.0.0.1:{port}/ml/follow.html')
                    page.wait_for_function('typeof followTake === "function" && typeof pdfjsLib !== "undefined"')
                    msg = fn(page, job)
                except Exception as e:  # keep going
                    msg = f'ERROR {str(e).splitlines()[0][:160]}'
                finally:
                    page.close()
                with lock:
                    done[0] += 1
                    print(f'[{done[0]}/{len(jobs)}, {(time.time() - t0) / 60:.1f} min] {msg}', flush=True)
            browser.close()

    # Daemon threads, joined until the work is done: closing a browser can
    # hang, and must not keep the results from being written.
    threads = [threading.Thread(target=worker, daemon=True) for _ in range(workers)]
    for t in threads:
        t.start()
    while True:
        with lock:
            if done[0] >= len(jobs):
                break
        time.sleep(0.5)
    for t in threads:
        t.join(timeout=10)


# --- scores -----------------------------------------------------------------

def cmd_scores(a):
    jobs = []
    for s in a.sets.split(','):
        os.makedirs(os.path.join(DATA, 'scores', s), exist_ok=True)
        for pdf in pdfs_of(s, a.limit):
            dst = os.path.join(DATA, 'scores', s, os.path.splitext(os.path.basename(pdf))[0] + '.json')
            if not os.path.exists(dst):
                jobs.append((s, pdf, dst))
    print(f'{len(jobs)} PDFs to extract', flush=True)

    def fn(page, job):
        s, pdf, dst = job
        res = page.evaluate('(u) => dumpScore(u)', '/' + pdf)
        if not res:
            res = {'notes': []}
        res['pdf'] = pdf
        with open(dst + '.tmp', 'w') as f:
            json.dump(res, f)
        os.replace(dst + '.tmp', dst)
        return f"{s} {os.path.basename(pdf)[:40]}: {len(res['notes'])} notes, {res.get('events', 0)} events"

    if jobs:
        run_pool(jobs, fn, a.workers)


# --- bench ------------------------------------------------------------------

def truth_fn(label):
    """True beat at times t: segments of (t, beat) knots; within a segment
    linear, after its last knot the beat holds until the next segment."""
    segs = [np.array(s, dtype=float) for s in label['segments'] if s]
    starts = np.array([s[0, 0] for s in segs])

    def at(t):
        out = np.empty_like(t)
        k = np.searchsorted(starts, t, side='right') - 1
        for i, s in enumerate(segs):
            m = k == i
            out[m] = np.interp(t[m], s[:, 0], s[:, 1])
        out[k < 0] = segs[0][0, 1]
        return out
    return at, segs


def metrics(label, trace, valid=None):
    """valid(t) -> bool array: score only those times (where the truth is trusted)."""
    t = np.array(trace['t']); c = np.array(trace['beat'])
    at, segs = truth_fn(label)
    truth = at(t)
    t0, t1 = segs[0][0, 0], max(s[-1, 0] for s in segs)
    w = (t >= t0 + 0.3) & (t <= t1)
    if valid is not None:
        w &= valid(t)
    e = c[w] - truth[w]
    ae = np.abs(e)
    tw = t[w]
    # Lock-on: from the first note until the caret stays within 1 beat for 2 s.
    ok = ae <= 1
    lock = np.nan
    dt = np.median(np.diff(t))
    need = int(2 / dt)
    run = 0
    for i, v in enumerate(ok):
        run = run + 1 if v else 0
        if run >= need:
            lock = tw[i - need + 1] - t0
            break
    # Recovery after each jump of the true position (restart / skip): time
    # until the caret is within 1 beat for 1 s.
    rec = []
    for s in segs[1:]:
        ts = s[0, 0]
        m = (t >= ts) & (t <= t1)
        okm = np.abs(c[m] - truth[m]) <= 1
        need1, run, r = int(1 / dt), 0, np.nan
        for i, v in enumerate(okm):
            run = run + 1 if v else 0
            if run >= need1:
                r = t[m][i - need1 + 1] - ts
                break
        rec.append(r if not np.isnan(r) else t1 - ts)
    # Smoothness: backward travel, jumps (> 1.5 beats within 0.25 s), and mean
    # |acceleration| of the caret (beats/s²) while following.
    back = float(np.maximum(0, -np.diff(c)).sum())
    jumps, j = 0, 0
    for k in range(1, len(t)):
        while t[k] - t[j] > 0.25:
            j += 1
        if abs(c[k] - c[j]) > 1.5:
            jumps += 1
            j = k
    cw = c[w]
    acc = np.abs(np.diff(cw, 2)) / dt ** 2 if len(cw) > 2 else np.array([0.0])
    return {
        'meanErr': float(ae.mean()), 'medErr': float(np.median(ae)), 'bias': float(e.mean()),
        'within1': float(ok.mean()), 'lost4': float((ae > 4).mean()), 'maxErr': float(ae.max()),
        'lock': float(lock) if not np.isnan(lock) else float(t1 - t0),
        'locked': not np.isnan(lock),
        'recovery': float(np.mean(rec)) if rec else np.nan, 'jumpsTrue': len(segs) - 1,
        'back': back, 'jumps': jumps, 'accel': float(np.mean(acc)),
    }


COLS = ['meanErr', 'medErr', 'bias', 'within1', 'lost4', 'maxErr', 'lock', 'recovery', 'back', 'jumps', 'accel']


def cmd_bench(a):
    labels = sorted(glob.glob(os.path.join(DATA, 'takes', '*.json')))
    if a.match:
        labels = [p for p in labels if a.match in os.path.basename(p)]
    if a.limit:
        labels = labels[: a.limit]
    os.makedirs(os.path.join(DATA, 'traces', a.tag), exist_ok=True)
    # Group takes by PDF: one page per PDF, the extraction runs once.
    by_pdf = {}
    for p in labels:
        lab = json.load(open(p))
        by_pdf.setdefault(lab['pdf'], []).append((p, lab))
    rows, lock = [], threading.Lock()
    tune = json.loads(a.tune) if a.tune else {}

    def fn(page, job):
        pdf, takes = job
        msgs = []
        for path, lab in takes:
            name = os.path.splitext(os.path.basename(path))[0]
            tr_path = os.path.join(DATA, 'traces', a.tag, name + '.json')
            if os.path.exists(tr_path) and not a.force:
                tr = json.load(open(tr_path))
            else:
                wav = '/' + os.path.relpath(os.path.splitext(path)[0] + '.wav', ROOT)
                opts = {'bpm': lab['bpm_set'], 'tune': tune, 'net': a.net}
                if a.model:
                    opts['model'] = a.model
                tr = page.evaluate('([p, w, o]) => followTake(p, w, o)', ['/' + pdf, wav, opts])
                with open(tr_path, 'w') as f:
                    json.dump(tr, f)
            if tr['events'] != lab['events']:
                msgs.append(f'{name}: score changed ({tr["events"]} events, take has {lab["events"]}), skipped')
                continue
            m = metrics(lab, tr)
            m.update(name=name, set=lab['set'], level=lab['level'], shift=lab['shift'], shiftFound=tr['shift'],
                     bpm=lab['bpm_true'], bpmSet=lab['bpm_set'], bpmFound=tr['bpm'], secs=lab['seconds'])
            with lock:
                rows.append(m)
            msgs.append(f"{lab['level'][:4]} err {m['meanErr']:.2f} w1 {m['within1']:.0%}")
        return f"{os.path.basename(pdf)[:32]}: " + ', '.join(msgs)

    run_pool(list(by_pdf.items()), fn, a.workers)
    rows.sort(key=lambda r: r['name'])
    out = os.path.join(DATA, f'bench-{a.tag}.tsv')
    keys = ['name', 'set', 'level', 'secs', 'shift', 'shiftFound', 'bpm', 'bpmSet', 'bpmFound', 'jumpsTrue'] + COLS
    with open(out, 'w') as f:
        f.write('\t'.join(keys) + '\n')
        for r in rows:
            f.write('\t'.join(f'{r[k]:.3f}' if isinstance(r[k], float) else str(r[k]) for k in keys) + '\n')
    print(f'\nwrote {out}')
    summary(rows)


def summary(rows):
    groups = {}
    for r in rows:
        groups.setdefault((r['set'], r['level']), []).append(r)
        groups.setdefault(('all', r['level']), []).append(r)
    print(f"\n{'set':<9}{'level':<9}{'n':>4}{'meanErr':>9}{'medErr':>8}{'within1':>9}{'lost>4':>8}{'lock s':>8}"
          f"{'recov s':>9}{'back/min':>9}{'jumps/min':>10}{'accel':>7}{'shift ok':>9}")
    order = {'clean': 0, 'natural': 1, 'hard': 2}
    for (s, lv), g in sorted(groups.items(), key=lambda kv: (kv[0][0] == 'all', kv[0][0], order.get(kv[0][1], 9))):
        mins = sum(r['secs'] for r in g) / 60
        rec = [r['recovery'] for r in g if not np.isnan(r['recovery'])]
        print(f"{s:<9}{lv:<9}{len(g):>4}"
              f"{np.mean([r['meanErr'] for r in g]):>9.2f}{np.median([r['medErr'] for r in g]):>8.2f}"
              f"{np.mean([r['within1'] for r in g]):>9.0%}{np.mean([r['lost4'] for r in g]):>8.0%}"
              f"{np.median([r['lock'] for r in g]):>8.1f}"
              f"{(np.median(rec) if rec else float('nan')):>9.1f}"
              f"{sum(r['back'] for r in g) / mins:>9.1f}{sum(r['jumps'] for r in g) / mins:>10.1f}"
              f"{np.mean([r['accel'] for r in g]):>7.2f}"
              f"{np.mean([r['shift'] == r['shiftFound'] for r in g]):>9.0%}")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('scores')
    s.add_argument('--sets', default='example,test,pdmx_val,lily,pdmx')
    s.add_argument('--limit', type=int, default=0, help='PDFs per set')
    s.add_argument('--workers', type=int, default=6)
    b = sub.add_parser('bench')
    b.add_argument('--tag', default='baseline')
    b.add_argument('--tune', default='', help='follower settings as JSON, e.g. {"BACK": 0}')
    b.add_argument('--limit', type=int, default=0)
    b.add_argument('--match', default='')
    b.add_argument('--force', action='store_true', help='rerun takes that have a trace already')
    b.add_argument('--net', action='store_true', help='the follower with the onset net (ml/model/onset-net.onnx)')
    b.add_argument('--model', default='', help='another onset net (.onnx path) for --net')
    b.add_argument('--workers', type=int, default=6)
    a = ap.parse_args()
    {'scores': cmd_scores, 'bench': cmd_bench}[a.cmd](a)


if __name__ == '__main__':
    sys.exit(main())
