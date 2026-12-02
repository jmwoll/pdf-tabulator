# ml/ — the digit net

A small CNN that reads fret digits in TAB staffs, as an alternative to the
template matching in `app.js` (`matchDigit`). It is the first step of the plan
in [`docs/ml-options.md`](../docs/ml-options.md): it proves the whole chain
(generate data → train → run in the browser → measure in `validate.html`) on
a small, low-risk piece of the pipeline.

## What it does

`detectFrets` in `app.js` finds glyph candidates on each string (runs of inked
columns in a band around the line) and drops those that can't be digits by
shape. Each remaining candidate goes to the recognizer. With the net:

- input: the glyph box as a 12×16 ink-coverage grid (line pixels removed the
  same way as for the templates), plus width and height in staff spacings and
  the aspect ratio;
- output: probabilities for 0–9 and "not a digit";
- the result has the same shape as the template matcher's (best digit, score,
  runner-ups), so the pitch cross-check against the notation staff works as
  before;
- it also gets glyphs down to 0.3 staff spacings tall (templates: 0.5), so the
  small digits of grace notes can be read.

The weights (`model/digit-net.json`, ~100 KB) are loaded at startup; the
forward pass is plain JavaScript in `app.js` (`runDigitNet`), no ML runtime in
the app. Without the file, or with `?digits=templates` in the URL, the app
uses the templates.

## Training data (all generated, no hand labeling)

1. **LilyPond pieces** — `gen_pieces.py` writes random pieces (melody, melody +
   bass, chords; grace notes, slides, dead notes, rests; tab-only rows with
   rhythm stems) with random engraving (staff size, ~25 system fonts, bold, italic,
   digit size, line thickness, white-out). It also writes, per note, where the
   note sits in the source and its string and fret. LilyPond's PDFs carry a
   point-and-click link for every drawn note whose rectangle is the drawn fret
   number, so every candidate inside a fret number's rectangle gets its digit,
   and every candidate inside none is "not a digit". Pages where most fret
   numbers don't come out as clean candidates are left out (their labels
   would be unreliable).
2. **Canvas strips** — tab strips drawn in the browser: six lines, fret numbers
   and the other marks tabs print near the strings (H, P, Sl, B, X, ~, brackets,
   slashes, …) in the browser's fonts. Most "not a digit" examples come from here.
3. **PDMX scores** (optional) — real MuseScore engravings from
   [PDMX](https://zenodo.org/records/15571083) (Long et al. 2024), scores their
   uploaders marked public domain or CC0. Of its 254K scores, 987 have a TAB
   staff, and in 783 of those (no license conflict, frets drawn as text) every
   fret number is a PDF text item, so pdf.js gives its value and box: an
   all-digit text item centred on a line of a detected TAB staff labels the
   candidates in it like a LilyPond link. Candidates inside other text (time
   signatures, letters) are skipped. One usable page per score is used (a
   score's pages are tried in random order; 4-string bass tabs and pages
   without tab are left out by the coverage check). Without
   `ml/data/pdmx/usable_tab_pdfs.json` this source is skipped.

Some pages/strips are blurred before binarizing (thicker/thinner strokes), and
training boxes are jittered by a pixel. Every 10th piece / strip is held out
for validation. The real test is `validate.html` (real-world PDFs, never
trained on).

## Running it

```bash
ml/build_pieces.sh 300 1     # generate + render 300 pieces into ml/data/pieces/ (needs LilyPond)
python3 ml/serve.py 8766     # dev server that can also save ml/data/ and ml/model/ files
```

Then open <http://localhost:8766/ml/train.html>: **1. Build dataset** (renders
and labels everything, saves `ml/data/samples.bin`), **2. Train + save** (trains
with TensorFlow.js, prints accuracy for net and templates on the held-out data,
saves `ml/model/digit-net.json` and checks that `app.js`'s forward pass gives
the same output). Compare in `validate.html` and `validate.html?digits=templates`.

`ml/data/` is generated and not committed.

### PDMX data (optional)

The PDFs come from PDMX's `pdf.tar.gz` (9.6 GB); only the 987 tab scores
(112 MB) are kept, in `ml/data/pdmx/tab_pdfs/` (archive path with `/` → `_`).
Which scores those are comes from scanning `mxl.tar.gz` (1.9 GB) for
`<sign>TAB</sign>`; `usable_tab_pdfs.json` lists the ones whose PDF has text
fret numbers for at least 80 % of the MusicXML's frets and whose license
metadata has no conflict (`license_conflict` in `PDMX.csv`). PDMX is
CC BY 4.0: credit it (Long, Novack, Berg-Kirkpatrick, McAuley: "PDMX: A
Large-Scale Public Domain MusicXML Dataset for Symbolic Music Processing",
ICASSP 2025) wherever the trained net is published.

## Rhythm net

`ml/pdmx_rhythm.py` extracts MusicXML + PDF for PDMX tab scores outside every held-out set into
`ml/data/pdmx_rhythm/`. <http://localhost:8766/ml/rhythm.html?rhythm=off>: **1. Build dataset**
runs the pipeline on each PDF, aligns its bars with the MusicXML measures and labels each event
with its true onset (`ml/data/rhythm_samples.bin`); **2. Train + save** trains the net with
TensorFlow.js and saves `ml/model/rhythm-net.json`. Details and results in
`docs/ml-options.md` ("Rhythm net").

```bash
python3 ml/pdmx_rhythm.py ml/data/pdmx ml/data/pdmx_rhythm 400
```
