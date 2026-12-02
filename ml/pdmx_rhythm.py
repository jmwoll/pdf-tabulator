#!/usr/bin/env python3
"""PDMX rhythm training set for ml/rhythm.html.

Takes the usable PDMX tab scores that are NOT held out (the held-out ones
are every 10th entry of usable_tab_pdfs.json, see ml/pdmx_val.py and
ml/train.js), keeps those with at most MAX_PAGES pages, extracts their
MusicXML from mxl.tar.gz and writes PDF + MusicXML pairs to OUT/pairs.json.
Everything stays under ml/data/ (not committed).

Usage: python3 ml/pdmx_rhythm.py ml/data/pdmx ml/data/pdmx_rhythm [COUNT] [MAX_PAGES]
"""
import csv, io, json, os, random, re, sys, tarfile, zipfile, xml.etree.ElementTree as ET

MAX_PAGES = int(sys.argv[4]) if len(sys.argv) > 4 else 6
src, out = sys.argv[1], sys.argv[2]
count = int(sys.argv[3]) if len(sys.argv) > 3 else 400
csv.field_size_limit(10**9)
usable = json.load(open(os.path.join(src, 'usable_tab_pdfs.json')))
train = set(usable[n] for n in range(len(usable)) if n % 10 != 0)
pick = []
with open(os.path.join(src, 'PDMX.csv')) as f:
    for row in csv.DictReader(f):
        name = (row.get('pdf') or '').lstrip('./').replace('/', '_')
        if name in train:
            pick.append((name, (row.get('mxl') or '').lstrip('./')))
random.seed(11)
random.shuffle(pick)

def pages(path):
    return len(re.findall(rb'/Type\s*/Page[^s]', open(path, 'rb').read()))

pick = [p for p in pick if pages(os.path.join(src, 'tab_pdfs', p[0])) <= MAX_PAGES][:count]
want = {m: n for n, m in pick}
os.makedirs(out, exist_ok=True)
found = {}
with tarfile.open(os.path.join(src, 'mxl.tar.gz')) as tar:
    for m in tar:
        name = m.name.lstrip('./')
        if name not in want:
            continue
        z = zipfile.ZipFile(io.BytesIO(tar.extractfile(m).read()))
        root = ET.fromstring(z.read('META-INF/container.xml'))
        full = next(e.get('full-path') for e in root.iter() if e.tag.endswith('rootfile'))
        base = want[name][:-4]
        open(os.path.join(out, base + '.musicxml'), 'wb').write(z.read(full))
        dst = os.path.join(out, want[name])
        if not os.path.exists(dst):
            os.link(os.path.join(src, 'tab_pdfs', want[name]), dst)
        found[name] = base
        if len(found) == len(want):
            break
pairs = [{'ref': found[m] + '.musicxml', 'pdf': n} for n, m in pick if m in found]
# Six-string tabs only.
pairs = [p for p in pairs if '<staff-lines>6</staff-lines>' in open(os.path.join(out, p['ref']), encoding='utf-8', errors='replace').read()]
json.dump(pairs, open(os.path.join(out, 'pairs.json'), 'w'), indent=1)
print(len(train), 'training scores;', len(pick), 'picked;', len(pairs), 'six-string pairs written')
