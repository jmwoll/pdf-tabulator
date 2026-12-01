#!/usr/bin/env python3
"""PDMX validation set for validate.html (group "pdmx").

Takes the PDMX scores the digit net held out from training (every 10th entry
of usable_tab_pdfs.json, see ml/train.js), keeps single-part scores with one
TAB staff, extracts their MusicXML from mxl.tar.gz and writes PDF + MusicXML
pairs to OUT/pairs.json. Only six-string tabs are kept (4/5-string bass tabs
are out of scope). Everything stays under ml/data/ (not committed).

Usage: python3 ml/pdmx_val.py ml/data/pdmx ml/data/pdmx_val
"""
import csv, io, json, os, random, sys, tarfile, zipfile, xml.etree.ElementTree as ET
src, out = sys.argv[1], sys.argv[2]
csv.field_size_limit(10**9)
usable = json.load(open(os.path.join(src, 'usable_tab_pdfs.json')))
held = set(usable[n] for n in range(0, len(usable), 10))
parts = {}
with open(os.path.join(src, 'tab_scores.tsv')) as f:
    for row in csv.DictReader(f, delimiter='\t'):
        parts[row['path']] = row
pick = []
with open(os.path.join(src, 'PDMX.csv')) as f:
    for row in csv.DictReader(f):
        pdf = (row.get('pdf') or '').lstrip('./')
        name = pdf.replace('/', '_')
        if name not in held:
            continue
        mxl = (row.get('mxl') or '').lstrip('./')
        t = parts.get(mxl)
        if not t or t['parts'].count('|') != 0 or t['tab_parts'] != '1':
            continue
        pick.append((name, mxl, row.get('license', '')))
random.seed(5)
random.shuffle(pick)
pick = pick[:30]
want = {m: n for n, m, _ in pick}
os.makedirs(out, exist_ok=True)
found = {}
with tarfile.open(os.path.join(src, 'mxl.tar.gz')) as tar:
    for m in tar:
        name = m.name.lstrip('./')
        if name in want:
            data = tar.extractfile(m).read()
            z = zipfile.ZipFile(io.BytesIO(data))
            root = ET.fromstring(z.read('META-INF/container.xml'))
            full = next(e.get('full-path') for e in root.iter() if e.tag.endswith('rootfile'))
            base = want[name][:-4]
            open(os.path.join(out, base + '.musicxml'), 'wb').write(z.read(full))
            os.link(os.path.join(src, 'tab_pdfs', want[name]), os.path.join(out, want[name])) if not os.path.exists(os.path.join(out, want[name])) else None
            found[name] = base
            if len(found) == len(want):
                break
pairs = [{'dir': '', 'ref': found[m] + '.musicxml', 'pdfs': [n], 'license': lic} for n, m, lic in pick if m in found]
# Six-string tabs only.
import re
pairs = [p for p in pairs if re.findall(r'<staff-lines>(\d+)</staff-lines>', open(os.path.join(out, p['ref']), encoding='utf-8', errors='replace').read()) == ['6']]
json.dump(pairs, open(os.path.join(out, 'pairs.json'), 'w'), indent=1)
print(len(held), 'held out;', len(pick), 'single-part picked;', len(pairs), 'written')
print(sorted(set(p['license'] for p in pairs)))
