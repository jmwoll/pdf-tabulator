#!/usr/bin/env python3
"""Rhythm training data, headless: runs the app's own pipeline (app.js) on
every training piece in Chrome via Playwright and stores, per piece, what
the pipeline sees per bar and the true onsets (see ml/rhythm_data.js).

One fresh page per piece (no memory build-up), one output file per piece in
OUT/<source>/<name>.json; pieces already done are skipped, so the run can be
stopped and restarted at any time.

Sources (each a folder with pairs.json [{pdf, ref}]):
  pdmx      ml/data/pdmx_rhythm_all/   (ml/pdmx_rhythm.py; MusicXML references)
  lilypond  ml/data/lily_rhythm/       (ml/gen_pieces.py; JSON references)

Usage: ml/.venv/bin/python ml/rhythm_extract.py [OUT] [--workers N]
"""

import argparse
import functools
import http.server
import json
import os
import sys
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCES = [('pdmx', 'ml/data/pdmx_rhythm_all/'), ('lilypond', 'ml/data/lily_rhythm/')]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    handler = functools.partial(Quiet, directory=ROOT)
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]


def jobs(out):
    for name, d in SOURCES:
        path = os.path.join(ROOT, d, 'pairs.json')
        if not os.path.exists(path):
            print(f'{name}: no {d}pairs.json, skipped')
            continue
        os.makedirs(os.path.join(out, name), exist_ok=True)
        for p in json.load(open(path)):
            dst = os.path.join(out, name, os.path.splitext(p['pdf'])[0] + '.json')
            if not os.path.exists(dst):
                yield name, d, p, dst


def worker(port, todo, lock, done, total, t0):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', headless=True)
        ctx = browser.new_context()  # one context: pdf.js comes from the cache after the first page
        while True:
            with lock:
                if not todo:
                    break
                name, d, p, dst = todo.pop(0)
            page = ctx.new_page()
            try:
                page.goto(f'http://127.0.0.1:{port}/ml/extract.html?rhythm=off&text=on')
                page.wait_for_function('typeof extractPiece === "function" && typeof pdfjsLib !== "undefined"')
                res = page.evaluate('([d, pdf, ref]) => extractPiece(d, pdf, ref)', [f'/{d}', p['pdf'], p['ref']])
                tmp = dst + '.tmp'
                with open(tmp, 'w') as f:
                    json.dump(res, f)
                os.replace(tmp, dst)
                msg = f"{name} {p['pdf'][:40]}: {res['stats']['kept']} bars"
            except Exception as e:  # keep going; the piece is retried on the next run
                msg = f"{name} {p['pdf'][:40]}: ERROR {str(e).splitlines()[0][:120]}"
            finally:
                page.close()
            with lock:
                done[0] += 1
                el = time.time() - t0
                print(f'[{done[0]}/{total}, {el / 60:.1f} min] {msg}', flush=True)
        browser.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('out', nargs='?', default=os.path.join(ROOT, 'ml/data/rhythm_feats'))
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--limit', type=int, default=0, help='only this many pieces (for a test)')
    a = ap.parse_args()
    todo = list(jobs(a.out))
    if a.limit:
        todo = todo[: a.limit]
    print(f'{len(todo)} pieces to do', flush=True)
    if not todo:
        return
    port = serve()
    lock, done, t0 = threading.Lock(), [0], time.time()
    threads = [threading.Thread(target=worker, args=(port, todo, lock, done, len(todo), t0)) for _ in range(a.workers)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()


if __name__ == '__main__':
    sys.exit(main())
