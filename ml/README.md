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
metadata has no conflict (`license_conflict` in `PDMX.csv`).

**PDMX license and credit.** The PDMX dataset is released under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (see its
[Zenodo record](https://zenodo.org/records/15571083); the MIT license in the
[PDMX repository](https://github.com/pnlong/PDMX) covers its code). The scores
in it are ones their MuseScore uploaders marked public domain; for 12 % of them
that public label disagrees with the file's own copyright metadata, and the PDMX
authors recommend the `no_license_conflict` subset. We only use scores from that
subset (the 783 used here are marked CC0 (732) or public domain (51)). All three committed nets were trained partly on PDMX scores
(`digit-net.json`: fret glyphs; `rhythm-net.onnx`: bars ↔ MusicXML onsets;
`onset-net.onnx`: simulated takes rendered from PDMX tab scores), so wherever
they are published, credit PDMX as its authors ask, citing both papers:

- Phillip Long, Zachary Novack, Taylor Berg-Kirkpatrick, Julian McAuley:
  "PDMX: A Large-Scale Public Domain MusicXML Dataset for Symbolic Music
  Processing", ICASSP 2025, doi:10.1109/ICASSP49660.2025.10890217
  ([arXiv:2409.10831](https://arxiv.org/abs/2409.10831)).
- Weihan Xu, Julian McAuley, Taylor Berg-Kirkpatrick, Shlomo Dubnov, Hao-Wen
  Dong: "Generating Symbolic Music from Natural Language Prompts using an
  LLM-Enhanced Dataset", arXiv:2410.02084 (2024).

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

## Style transfer from the local library (experiment)

LilyPond pages all look like LilyPond. `style_survey.py` + `style_chimera.py` give generated pieces the
fret glyphs and tab lines of real tabs from the local library (`additional_guitar_lib/`), keeping
LilyPond's exact ground truth:

- `style_survey.py` picks donors at random (seeded): PDFs that are not in a validation pair
  (`pairs.json`), have a page with 2+ TAB staffs, print fret numbers as text (so the text layer says
  which digit each glyph is), and don't repeat an earlier pick's style (fret font + staff size).
- `style_chimera.py` profiles each donor (glyph bitmaps rendered from the donor's own fonts with the
  line art removed, digit size/offset/side bearings relative to the string spacing, line thickness and
  darkness, white-out gap), fills digits the donor never prints from the best-matching system font, then
  redraws the tab lines and fret numbers of LilyPond pages in that style. The output is an image PDF
  whose point-and-click links (same URIs) carry the new glyph boxes, plus the piece's `.json`, so
  `train.js`'s `labeledCandidates` reads it like a LilyPond piece.

```bash
pip install pymupdf opencv-python-headless numpy pillow   # not needed by the app
python3 gen_pieces.py data/style/src 20 61 && (cd data/style/src && ls *.ly | xargs -n 4 lilypond --loglevel=ERROR)
python3 style_survey.py ../additional_guitar_lib data/style/donors.json 5 1
python3 style_chimera.py data/style/donors.json ../additional_guitar_lib data/style/src data/style/out 4 1
```

If `ml/data/style/out/manifest.json` exists, **1. Build dataset** in `train.html` adds these pieces as a
fourth source ("restyled"; every 10th piece held out, pages under 80 % coverage left out, like LilyPond
pieces). Only vector donors are supported so far; scans and tabs whose digits are outlined paths would
need their glyphs labelled first.

For comparisons that must not replace the app's net: `train.html?tag=NAME` builds/reads
`ml/data/samples-NAME.bin` and saves `ml/model/digit-net-NAME.json`; adding `&skip=3` trains without
the restyled source (saved as `digit-net-NAME-skip3.json`; it is still evaluated on it). Load such a
net in the app or `validate.html` with `?digitnet=digit-net-NAME`.

## Play-along: simulated takes and the follower benchmark

Step 1 of [`docs/ml-play-along.md`](../docs/ml-play-along.md): takes of a guitarist playing a tab,
rendered from the score the app extracts, with the exact score position at every moment; and a
benchmark that runs the app's follower (`createFollower`) on them.

```bash
pip install scipy numba                                   # into ml/.venv; not needed by the app
ml/.venv/bin/python ml/play_bench.py scores --limit 80    # extract scores (headless Chrome) -> ml/data/play/scores/
ml/.venv/bin/python ml/play_render.py                     # render takes -> ml/data/play/takes/ (wav + label json)
ml/.venv/bin/python ml/play_bench.py bench --tag baseline # follow every take, write ml/data/play/bench-baseline.tsv
```

- `play_bench.py scores` runs the app's pipeline on each PDF (`ml/follow.html` + `ml/follow_data.js`)
  and stores the notes the play-along follows (repeats played out) with their tab string and fret.
  Sets: `example` (example_tabs), `test` (test/ PDFs), `pdmx_val`, `lily` (generated LilyPond
  pieces), `pdmx` (PDMX tab scores).
- `play_render.py` simulates a player (tempo drift, rubato, jitter, strums; by level also pauses,
  wrong, missing and extra notes, restarts, skipped bars, legato notes, another tuning) and a guitar
  (plucked-string synthesis per tab string, notes ring until their string is struck again, body,
  room, microphone, noise). Three levels: `clean`, `natural`, `hard`. A take's label holds the true
  position as (time, beat) knots, split into segments where the player jumps, and every sounded note.
- `play_bench.py bench` runs `followOffline` on each take with the tempo the simulated player set
  (`bpm_set`; the app's default 100 for 40 % of non-clean takes) and reports mean/median caret error
  (beats), share within 1 beat, share more than 4 beats off, time to lock on, recovery time after a
  jump, backward travel and jumps of the caret per minute, mean |acceleration| (beats/s²), and
  whether the tuning shift was found. `--tune '{"BACK": 0}'` passes follower settings, `--tag` names
  the run. Traces are cached in `ml/data/play/traces/<tag>/`.

### Real recordings: `play_real.py`

Runs the follower on real recordings of a tab (takes, videos) listed in
`ml/data/play/real/manifest.json` (`[{name, pdf, audio, kind}]`, audio as mono 44.1 kHz WAV in
`ml/data/play/real/<name>.wav`, e.g. `ffmpeg -i video.mp4 -ac 1 -ar 44100 name.wav`). The true
position comes from two offline alignments (DTW against a rendering of the extracted score, and
`groundTruth` from `test/take_bench.js`); the follower is scored only where they agree within a beat.
Recordings, manifest and labels stay in `ml/data/` (not committed).

```bash
ml/.venv/bin/python ml/play_real.py [--only name,...] [--realign]
```

### Hand review of real labels: `review.js`

`python3 ml/serve.py 8769`, then open `http://localhost:8769/index.html?review=<name>` (a name from the
manifest). The recording plays with the caret at the automatic truth; click where the player really is to
correct it (Space play/pause, ←/→ 5 s, Backspace undo), Save writes `ml/data/play/real/<name>.review.json`.
`play_real.py` and `play_calibrate.py` use a saved review instead of the automatic alignments.

### Calibrating the simulation: `play_calibrate.py`

Renders simulated takes of the same pieces as the real recordings (their tempo and tuning) and compares
real and simulated: share of unmatched onsets, onsets per score event, and the follower's accuracy.
`--level`, `--takes`, `--tag`, `--only take|video`, `--set '{"room": [0.4, 0.9]}'` (level overrides).
The levels and what each rate means are documented at `LEVELS` in `play_render.py`.

## Onset net (play-along)

A small net that hears note onsets and pitches for the play-along follower, trained on simulated takes
(details and results: `docs/ml-play-along.md`, "Plan step 2").

```bash
ml/.venv/bin/python ml/play_bench.py scores --sets pdmx_train,lily_train,lily2   # training pieces (not in the benchmark)
ml/.venv/bin/python ml/onset_data.py --takes 2       # simulated takes -> ml/data/play/onset/*.npz (features + labels)
ml/.venv/bin/python ml/onset_train.py --steps 20000  # -> ml/model/onset-net.onnx (+ .json with held-out scores)
ml/.venv/bin/python ml/play_bench.py bench --net --tag net   # simulated benchmark with the net
ml/.venv/bin/python ml/play_real.py --net                    # real recordings with the net
```

`ml/onset_features.py` computes the net's input exactly as the app's analyzer does (`f.fb`). In the page,
`followOfflineNet(score, audioBuffer, options)` runs the follower with the net (`followTake(..., { net: true })`).
