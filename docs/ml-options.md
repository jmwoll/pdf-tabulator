# Deep learning for tab extraction: options

Status: research note (branch `research/ml-tab-extraction`), December 2026. Nothing implemented yet.

## Where we stand today

The pipeline in `app.js` is hand-written image processing on 288 dpi page bitmaps:
staff lines → bar lines → fret digits (template matching) → note heads → note values
→ timing. Baseline from `validate.html` on this branch:

| Test set | Note recall | Precision | Rhythm | Duration |
|---|---|---|---|---|
| 23 LilyPond examples (`example_tabs/`) | 89–100 %, mostly 100 % | 97–100 % | 60–100 %, mostly > 90 % | 84–100 % |
| 11 real-world PDFs (`test/pdf_to_midi/`, TablEdit exports) | 67–97 % | 59–97 % | 12–100 % | 24–91 % |

So on clean, familiar engraving the rules already work. The gap is on other publishers'
layouts, and it is mostly **rhythm** (note values, rests, tab-only rows, "estimated" bars),
second **fret reading** in unfamiliar fonts. Any ML component should be judged on whether it
closes that gap in `validate.html`.

Hard requirement from the app: we need **positions** (x of every note, bar boxes, rows),
not just the note list, because the caret, highlights and auto-scroll use them.

## Option 1 — Use a pretrained model as is

| Model | What it reads | Tab? | Browser-ready? | Fit |
|---|---|---|---|---|
| [oemer](https://pypi.org/project/oemer/) / [homr](https://github.com/liebharc/homr) | Standard notation (U-Net segmentation + transformer) | No | ONNX weights exist; not packaged for web, heavy on full pages | Could help note heads/stems/rests in the notation staff only |
| [LEGATO](https://arxiv.org/abs/2506.19065) / [LEGATO 2](https://arxiv.org/pdf/2607.05769) | Full-page typeset scores → ABC | No | No (LLM-sized, gated weights) | Strongest notation OMR, wrong size and wrong output for us |
| Sheet Music Transformer, Polyphonic-TrOMR | Notation, one staff → tokens | No | No ready export | Same as above |
| [kk9293/guitar-tab-omr](https://huggingface.co/kk9293/guitar-tab-omr) | One cropped **tab system** → tokens (bars, beats, durations, notes, techniques) | **Yes** | PyTorch only; ConvNeXt-tiny + small decoder, so an ONNX export would be ~30 MB int8 | Closest match. But: license "other" (unclear), trained on clean Guitar-Pro-style exports, ignores the notation staff, outputs no positions, decoding code not public, 76.5 % exact-match on its own validation set |

**Verdict:** there is no pretrained model that segments fret numbers *and* rhythm symbols
in guitar tab PDFs and runs in the browser. guitar-tab-omr is worth a one-day evaluation
on our system crops (if the license allows), but it can't replace the pipeline because it
gives no positions.

## Option 2 — A multimodal model / small VLM in the browser

Candidates that run locally via Transformers.js / WebGPU: SmolVLM, Florence-2, Qwen2-VL-2B,
LFM2-VL; plus Chrome's built-in Prompt API (Gemini Nano, accepts images, no download, desktop
Chrome only).

- Generic VLMs are weak at dense symbolic reading: six lines of small digits that must stay
  aligned by x. They miss and invent notes, and give no reliable coordinates (Florence-2's
  OCR-with-regions is the exception, but our digit matcher is not the main problem).
- 0.5–2 GB download, seconds per system, WebGPU required, results vary between runs.
- Chrome Prompt API: free and built in, but Chrome-desktop only, not fine-tunable.
- Cloud models (e.g. Claude with vision) read tabs far better but aren't embedded: need a
  key, cost money, send the user's PDF away. Useful as an **offline labeling helper** for
  building ground truth, not in the app.

**Verdict:** not as the extraction engine. A fine-tuned small VLM (e.g. Florence-2-base,
~230 M params) is possible but is really Option 3c with a much heavier model.

## Option 3 — Train our own small network, run it with onnxruntime-web

### The training data: generate it, don't just pair it

The PDF ↔ MIDI pairs are weak labels: MIDI has no positions, no string/fret, repeats
unrolled, several references cover only part of the piece (Strawberry Fields: 38 reference
notes vs. 436 in the PDF), and there are only 34 of them. Too few and too loose to train on
directly — but ideal as the **test set** (that's what `validate.html` does).

The LilyPond sources are the real asset: LilyPond is installed and can tell us the exact
bounding box of every graphical object it draws (via its SVG backend or a small Scheme
engraver that dumps `ly:grob-extent` for each grob). So we can generate **unlimited,
pixel-exact labeled pages**:

1. Write random but plausible pieces (melody, melody + bass, chords; all time signatures,
   rests, dots, ties, tuplets, repeats, tab-only systems, techniques).
2. Randomize engraving: digit font, staff size, line thickness, spacing, page layout.
3. Render, rasterize at our 288 dpi, add print/scan degradation (blur, noise, JPEG, slight
   rotation, grey levels).
4. Export labels: box + class for every fret number, note head, stem, beam, flag, rest,
   dot, bar line, repeat sign, time signature; plus string, fret, pitch, onset, duration.

A second renderer reduces the "everything looks like LilyPond" bias: [alphaTab](https://alphatab.net)
(JavaScript, renders tab + notation and exposes bounding boxes of every note), MuseScore CLI.

Real PDFs add a third source: run the current pipeline, align its output with the reference
MIDI (the alignment already exists in `validate.js`), and keep the notes that agree as
**pseudo-labels** at real pixel positions. Held-out PDFs stay out of this to avoid testing on
training data.

### What to train (from smallest to largest)

**3a. Glyph classifier for fret digits.** A tiny CNN on digit crops instead of template
matching. ~50 k parameters, < 200 KB, can run in plain JS with no runtime. Low risk; fixes
digit errors in unfamiliar fonts. Best first step because it proves the whole chain
(generate → train → export → run in the browser → measure) at small cost.

**3b. Symbol detector / segmenter for one system.** YOLO-nano-class detector (~2.5 M
params, ~5–10 MB) or a small U-Net, on a system crop the pipeline already finds. Classes:
fret numbers, filled/hollow heads, stems, beams, flags, rests, dots, ties, bar lines, repeat
signs, time signatures, rhythm stems under tab-only rows. Output feeds the existing rule-based
assembly (voices, timing, pitch cross-check), so positions are kept and each part stays
debuggable in the analysis overlay. ~10–50 ms per system on WebGPU, more on WASM CPU — fine
next to today's 1–6 s per PDF. **This is the option most likely to fix the rhythm gap.**

**3c. End-to-end system image → token sequence** (like guitar-tab-omr / TrOMR). Most
general on paper, but needs far more varied data, is a 20–40 M parameter model, is hard to
debug, and loses positions unless we add CTC-style column alignment. Only worth it if 3b
plateaus.

### Running it in the app

- [onnxruntime-web](https://onnxruntime.ai) from the CDN with a `<script>` tag, like pdf.js now:
  WebGPU where available, WASM fallback. No build step needed.
- Model file served next to `app.js` (a few MB; Git LFS if it grows).
- Train in PyTorch locally (Apple Silicon MPS is enough for these sizes) or on Colab, export
  to ONNX, int8-quantize.

## Recommendation

1. **Synthetic data generator** from LilyPond with exact boxes — the shared foundation for
   everything below.
2. **3a digit classifier** as the end-to-end spike; compare in `validate.html`.
3. **3b system detector** for rhythm symbols + digits, plugged in behind a toggle; keep the
   rule-based code as fallback and cross-check.
4. Side experiment: evaluate guitar-tab-omr on our crops if its license permits.

Not recommended: a browser VLM as the main engine, or training directly on the PDF ↔ MIDI
pairs (use them to test and to pseudo-label instead).

## Spike result: digit net (steps 1 + 2)

Built in `ml/` (see [`ml/README.md`](../ml/README.md)): a LilyPond generator with exact labels
from the PDFs' point-and-click link rectangles, a second generator of canvas-drawn tab strips
(the source of most "not a digit" examples), training in the browser with TensorFlow.js, and a
plain-JS forward pass in `app.js` (160 KB of weights, ~0.6 ms per glyph, no ML runtime in the
app). The template matcher stays available with `?digits=templates`.

Held-out generated data (never trained on):

| | Net | Templates |
|---|---|---|
| LilyPond pages, digits read right | 99.1 % (v2: 100 %) | 95.7 % (v2 data: 90.2 %) |
| Canvas strips, digits read right | 98.3 % (v2: 97.3 %) | 89.5 % (v2 data: 86.3 %) |
| Canvas strips, "not a digit" recognised | 94.7 % | 64.6 % |

(v2 = retrained with italic digits added, see below; its held-out sets include italics, which
the templates handle badly.)

`validate.html` (real PDFs + LilyPond examples), net vs. templates: 2523 vs. 2517 reference
notes found and 11 fewer extra notes; precision up on StrawberryFields (89 → 94 %),
aint_misbehavin (59 → 62 %), cpoho (86 → 88 %), chromablues (97 → 98 %); recall up on etude1
(87 → 89 %); every other row unchanged, no regressions.

What this tells us:

- The chain works end to end and the generated labels are good enough to beat the
  hand-tuned matcher clearly on unseen fonts.
- On the real PDFs the gain is small because digit reading was not the bottleneck there (the
  notation cross-check already confirmed ~98 % of frets). The digits still missed are
  mostly grace-note digits fused with slide marks into one glyph candidate, which the
  candidate finder drops before any recognizer sees them — a detection problem, not a
  classification one.
- So the next step with real leverage is 3b: a detector for one system that finds fret
  numbers *and* rhythm symbols (where the real PDFs lose most: rhythm 12–100 %, duration
  24–91 %), trained on the same generators extended with box labels for stems, beams,
  flags, rests and dots.

### Second check: a local library (not in the repository)

`validate.html` also reads `additional_guitar_lib/pairs.json` if present: a private, gitignored
library used for checking only, never for training. Its pairs have Guitar Pro references, which
alphaTab turns into MIDI in memory. 12 pieces, ~15,800 reference notes, mostly Guitar Pro
exports and printed web tabs — engraving styles the repository's test set doesn't have.

| | Templates | Net v1 | Net v2 (+ italics) |
|---|---|---|---|
| Local library: reference notes found | 9189 (58 %) | 9041 (57 %) | 9214 (58 %) |
| Repository: reference notes found | 2517 | 2523 | 2524 |
| Repository: notes we output (fewer = fewer extras) | 5166 | 5155 | 5191 |

What it showed:

- One PDF prints its fret numbers in **italics**; v1 had never seen italic digits and read a
  slanted 1 as 7 and rejected slanted 0s. Adding italic and bold-italic to both generators
  (v2) fixed it — the library only told us what was missing; nothing from it was trained on.
- v2 is best on the library but accepts a few more stray marks as digits on two TablEdit
  PDFs (precision 65 → 63 % and 96 → 92 %). The acceptance threshold or more "not a digit"
  examples of those marks could win that back.
- **3 of the 12 pieces yield no notes at all**, with templates and net alike: their Guitar Pro
  export draws digits ~0.15 string spacings above the line, so the candidate finder rejects
  every one as "taller than a digit" before any recognizer sees it. Same lesson as above:
  the next gains are in finding glyphs (detection), not in reading them.
- Rhythm/duration on the library are often far below the repository's (down to 13–24 %).

### Fix: fret numbers that sit off the middle of the line

The candidate finder looked for each glyph in a band of ±½ string spacing around its line and
dropped anything spilling out of it. Guitar Pro exports (and some older PDFs) draw digits a
little above the middle, and digits on neighbouring strings can poke into the band, so whole
pieces were dropped. Now a glyph that spills out is re-measured as connected ink between the
neighbouring lines: the blobs that cross its own line are the glyph, blobs that don't belong to
another string. It is accepted if it is no taller than a string spacing, doesn't reach a
neighbouring line and is centred within 0.3 spacings of its line (`glyphAroundLine` in `app.js`).

| Reference notes found | Before | After |
|---|---|---|
| Repository | 2524 (90 %) | 2624 (94 %) |
| Local library | 9214 (58 %) | 11289 (71 %) |

The three pieces that gave nothing now give 54–55 % recall; on the repository, the biggest jump
is a TablEdit PDF going from 69 to 100 % recall; the LilyPond examples are unchanged. Rhythm and
duration dip on that same PDF (more notes for the timing step to place) — timing is the next
weak spot. The notation cross-check doesn't know about capos yet, so on capo pieces it reports
most frets as mismatches.

Generator lessons: glissandos must be made breakable or LilyPond can't break lines; many
system fonts at LilyPond's default size draw digits as tall as the string gap, so sizes are
kept at −1 or below; Pango font names take `"Tahoma Bold"`, not `"Tahoma, Bold"`; Helvetica
Neue sits off the line in LilyPond and is left out. Pages where fewer than 80 % of the fret
numbers come out as clean candidates are dropped from training.
