#!/usr/bin/env python3
"""Run validate.html headless (Chrome via Playwright) and write its table as
TSV, so validation needs no visible browser.

Usage: ml/.venv/bin/python ml/validate_headless.py OUT.tsv [URL query, e.g. "set=all&rhythm=off"]
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def main():
    out, query = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else 'set=all')
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    t0 = time.time()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', headless=True)
        page = browser.new_page()
        page.goto(f'http://127.0.0.1:{srv.server_address[1]}/validate.html?{query}')
        page.wait_for_function("document.getElementById('status').textContent.startsWith('Done')", timeout=3_600_000)
        rows = page.evaluate("""[...document.querySelectorAll('#results tbody tr')].map(tr =>
            [...tr.children].map(td => td.textContent.trim().replace(/\\t/g, ' ')).join('\\t')).join('\\n')""")
        browser.close()
    open(out, 'w').write(rows + '\n')
    print(f'{out}: {rows.count(chr(10)) + 1} rows in {(time.time() - t0) / 60:.1f} min')
    for line in rows.splitlines():
        if line.split('\t')[0] in ('Repository', 'Local library', 'PDMX (held out)'):
            print(' ', line.split('\t')[0], '|', line.split('\t')[-1])


if __name__ == '__main__':
    main()
