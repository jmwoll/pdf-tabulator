#!/usr/bin/env python3
"""Dev server for the ML pages: serves the repo like `python3 -m http.server`,
and additionally accepts POST /save/<path> to write a file under ml/data/ or
ml/model/ (the training page saves its dataset and the trained weights).

Usage (from the repo root): python3 ml/serve.py [PORT]
"""

import http.server
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WRITABLE = [os.path.join(ROOT, 'ml', 'data'), os.path.join(ROOT, 'ml', 'model')]


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_POST(self):
        if not self.path.startswith('/save/'):
            return self.send_error(404)
        target = os.path.realpath(os.path.join(ROOT, self.path[len('/save/'):]))
        if not any(target.startswith(d + os.sep) for d in WRITABLE):
            return self.send_error(403, 'only ml/data/ and ml/model/ are writable')
        os.makedirs(os.path.dirname(target), exist_ok=True)
        n = int(self.headers.get('Content-Length', 0))
        with open(target, 'wb') as f:
            f.write(self.rfile.read(n))
        self.send_response(204)
        self.end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
