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
unrolled, several references cover only part of the piece (one: 38 reference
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
notes found and 11 fewer extra notes; precision up on four PDFs (89 → 94 %,
59 → 62 %, 86 → 88 %, 97 → 98 %); recall up on one (87 → 89 %); every other row unchanged, no regressions.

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

## Roadmap: next steps for the architecture

State after the off-centre fix: 94 % of reference notes found on the repository set, 71 % on the
local library. Weakest now: rhythm and durations (often 12–60 % on real PDFs), capo and
alternate tunings (the tab ↔ notation cross-check doesn't know about them), and precision on
some engravings (~50 % on Guitar Pro exports).

New data on the way: **PDMX**, a collection of public-domain MuseScore scores (dataset CC BY 4.0, see `ml/README.md`), each as MusicXML (exact
strings, frets, durations, voices) plus a PDF; about a thousand of them have a TAB staff. That
is real engraving with exact ground truth, which neither generator can provide. Use only scores
without a licence conflict (PDMX's `no_license_conflict` subset).

1. **Read the PDF's vector layer before reading pixels.** Many PDFs (Guitar Pro, MuseScore,
   TablEdit, LilyPond) store fret numbers as text with exact positions, and notation symbols as
   characters of a music font (SMuFL code points for heads, rests, flags, accidentals, clefs);
   stems, beams and bar lines are simple paths. pdf.js exposes all of it.
   - In the app: a reader for such PDFs, with the raster pipeline as fallback for scans.
   - For training: exact symbol boxes on real engravings for free. Render PDMX pages to
     images, label them from the vector layer, train raster models that then also work on
     scans.
   - First check how many PDMX and library PDFs keep text and glyphs rather than outlines.
2. **A consistency layer instead of hard thresholds.** Combine the digit net's probabilities,
   the notation's pitches, playability (hand span, one note per string), the bar's length and
   a per-piece capo/tuning offset (the shift where tab and notation agree best) in a small
   per-bar solver. Fixes the capo problem and wrong "corrections", raises precision; needs no
   new data.
3. **Symbol detector for one system** (3b above): fret numbers, filled/hollow heads, stems,
   beams, flags, rests by type, dots, ties, repeat signs, voltas, time signatures, rhythm stems
   under tab rows. 2–10 MB, onnxruntime-web; replaces the hand-written head and stem rules,
   which is where rhythm fails. Labels: PDMX vector layer (step 1), LilyPond with a full
   object-box dump (the point-and-click links only cover notes), canvas strips.
4. **Rhythm model on top of the detected symbols.** A small sequence model (< 1 M parameters)
   per bar predicting each note's onset and duration, trained on PDMX MusicXML (bars matched
   to the page by aligning with our own bar detection). Replaces the timing rules that fall
   back to guessing.
5. **Retrain the digit net with PDMX** fret glyphs, and keep a held-out PDMX split as a third
   validation set (MuseScore engraving, public domain, MusicXML references via alphaTab).
   Can also win back the small precision loss on two TablEdit PDFs.
6. **End-to-end model per system** (3c above), image → token sequence. PDMX makes it feasible
   for the first time (tens of thousands of system crops with exact sequences), but it is
   20–40 M parameters, gives no positions without extra work and is harder to debug. Only if
   3 + 4 plateau, or as a second opinion next to the rule pipeline.
7. **Infrastructure.** Validation that runs without the browser pane (a headless browser run),
   with results per engraver family (TablEdit, Guitar Pro, MuseScore, LilyPond, scans);
   training in PyTorch with ONNX export once models grow; one written rule for which sources
   may train (generated data, PDMX without licence conflicts) and which only validate (the local library).

Suggested order: 1 + 5 first (vector-layer check, PDMX as a validation set, digit net
retrained), 2 in parallel (no data needed), then 3 + 4 (detector and rhythm model), where the
remaining large errors are. Steps that train on PDMX wait for the PDMX evaluation; steps 1 (as
an app reader) and 2 only touch `app.js`.

## Roadmap step 1, part 1: fret numbers from the PDF text

**Survey** (first two pages of 118 PDFs; "text frets" = at least 20 all-digit text items):

| Set | PDFs | with text frets | with a music font embedded |
|---|---|---|---|
| Repository real-world PDFs | 14 | 13 | 5 |
| LilyPond examples (sample) | 2 | 2 | 2 |
| Local library, pairs | 12 | 11 | 4 |
| Local library, random sample | 60 | 47 | 29 |
| PDMX sample | 30 | 24 | 30 |

The rest are scans, PDFs whose text was turned into outlines, and exporters that draw frets in
their own font with private character codes (Guitar Pro 5, some MuseScore jazz-font files).
Music fonts seen: MScore, Leland, Bravura (and Guitar Pro's variants of it), Emmentaler,
Opus, Maestro, Tef260 (TablEdit), Guitar Pro 5 — SMuFL fonts in the newer programs.

**Reader** (`pageTextItems` + `useTextFrets` in `app.js`): text items made of digits (with the
usual decorations: brackets, `<>`, a trailing dot) that sit on a string of a detected TAB staff,
are digit-sized, lie inside the bars and have ink under them (so an invisible OCR layer on a
scan is ignored). A staff takes its frets from the text when there are enough such items and,
where text and glyph reader both have a number, they agree in ≥ 70 % of cases (this is what
rejects private-code fonts — the Guitar Pro 5 PDF falls back to pixels as it should).
`?text=off` turns it off.

**New validation group:** `ml/pdmx_val.py` builds `ml/data/pdmx_val/` from the PDMX scores the
digit net held out (single-part, six-string tabs; 19 pieces, ~5,300 reference notes,
MusicXML references read by alphaTab). Four- and five-string bass tabs were taken out: the
app reads guitar tab, and they produced no staffs at all.

| Reference notes found | Text off | Text on |
|---|---|---|
| Repository | 2624 / 2801 | 2625 |
| Local library | 11301 / 15846 | 11545 (+244) |
| PDMX, held out | 4526 / 5291 | 4547 |

(Both columns use the digit net retrained with PDMX data.) Where text and glyph reading
overlap they agree on almost every fret, so this mostly adds the frets the glyph reader
missed — up to +8 points recall on one library piece — and costs a little only on one
TablEdit PDF (77 → 76 %). The lesson is the same as with the digit net: **on PDFs from
notation software, reading fret numbers is solved**; what's left is staff and bar
detection on unusual layouts and above all timing (rhythm 12–100 %, durations 11–100 %).

**Next, step 1 part 2:** the same idea for rhythm. In PDFs with an embedded music font, note
heads, rests, flags, dots and accidentals are characters with known codes (SMuFL in
MuseScore, Bravura-based fonts, LilyPond's Emmentaler), and stems and beams are simple
paths. Reading those gives note values without the hand-written head/stem rules, and the
same data labels raster training images for the symbol detector (step 3).

## Roadmap step 1, part 2: notation symbols from the PDF's music font

**What the fonts give** (first pages of 22 PDFs): MuseScore (MScore, Bravura) and Guitar Pro 6+
(GPBravura) PDFs expose standard SMuFL code points through pdf.js — note heads (black, half,
whole, x), augmentation dots, flags, rests, accidentals, clefs, time-signature digits. LilyPond's
Emmentaler comes through as spaces only; Finale's Opus, TablEdit's Tef260 and Guitar Pro 5 use
their own legacy codes; printed web tabs draw notation as plain paths. So this covers the newer
programs only.

**Reader** (`musicGlyphs`, `useMusicGlyphs`, `glyphValues` in `app.js`): where a notation staff
has at least three SMuFL heads, they replace the pixel heads. A head's kind gives whole/half
values exactly; heads clearly smaller than the rest are grace notes and get no time of their own;
a flag glyph at the stem end overrides the counted beams; dots come from the dot glyph. **Rests**
are new: they become events of their own (upper voice if printed high, lower if printed low), and
a whole rest alone in a bar fills that bar whatever the meter — before, the timing step had no
rests at all and bars with rests could never add up. Stems and beams are still read from pixels.
`?glyphs=off` turns it off.

**A reference fix found on the way:** Guitar Pro files can set "triplet feel" (swing), which
alphaTab played into the reference MIDI, while the PDF prints straight eighths. `validate.js` now
compares against the printed rhythm (triplet feel off). Two blues pieces in the local library went
from 13–14 % to 47–85 % rhythm from that alone — they were mostly measurement error.

| Weighted by reference notes | Rhythm, glyphs off → on | Durations, off → on |
|---|---|---|
| Repository (no SMuFL fonts) | 74.1 → 74.1 % | 69.8 → 69.8 % |
| Local library | 69.4 → 69.3 % | 71.0 → 71.1 % |
| PDMX held out | 61.3 → 62.9 % | 62.8 → 64.4 % |

Per piece the effect is uneven: one PDMX score goes from 33 to 85 % rhythm, a few gain 4–8
points, one loses 7. **Where rhythm is still lost** (bars by how their timing was found, glyphs on):

| Set | complete | aligned | estimated | tab-only |
|---|---|---|---|---|
| Repository | 47 % | 17 % | 23 % | 13 % |
| Local library | 49 % | 9 % | 42 % | 1 % |
| PDMX held out | 36 % | 6 % | 19 % | 39 % |

- *Estimated* bars (voices that still don't add up) dominate the library: tuplets aren't read at
  all (one library piece has 900+ triplet notes), beams come from pixels, and the voice split is a
  two-way guess.
- *Tab-only* rows dominate PDMX: no notation staff, timing from x spacing only, although MuseScore
  often draws rhythm stems and beams under the tab.

Next candidates, in order of expected gain: read tuplet numbers (SMuFL tuplet digits, or text "3"
over a bracket); read stems and beams from the PDF's paths for vector PDFs (and rhythm stems under
tab rows); then the symbol detector + rhythm model (steps 3–4) for everything without a music font.

## Roadmap step 2, first part: tuning and capo

The tab gives fret and string, the notation the pitch; with a capo or another tuning they disagree
by a fixed number of semitones per string. Before, that made nearly every fret fail the tab ↔
notation cross-check ("mismatch"), and since a note gets its timing from its matched head, those
notes also lost their rhythm.

`estimateTuning` / `applyTuning` in `app.js` estimate the offset once per piece, from all notes
that have heads near them:

- A head gives a letter, not an accidental, so each note fits three neighbouring offsets. Counting
  fits can't separate them; instead, the offset is chosen under which **each letter keeps the same
  accidental** throughout (in effect inferring the key signature) — a wrong offset scatters them.
- A single string keeps its own offset (drop D, DADGAD, ...) when it has enough notes and its own
  offset clearly explains more of them under the piece's key profile.
- The offset is used in full for matching tab to notation. For the **sound** only the strings'
  differences from each other are applied, never a uniform shift: a capo or a tuning that moves all
  strings alike can't be told from the notation (Guitar Pro notates a half-step-down piece as if
  in standard tuning). Reading "Capo N" from the PDF's text would be the way to get that part.
- `?tuning=off` keeps standard tuning.

Checked against the tunings stored in the library's Guitar Pro files: standard-tuned pieces stay
standard; for alternate tunings the shape is mostly but not always right (one piece exact but for
one string, two pieces partly wrong) — yet matching recovers almost completely, because it
tolerates a semitone either way (one piece: 148 → 452 of 455 frets confirmed by the notation).

| Weighted by reference notes | Recall | Precision | Rhythm | Durations |
|---|---|---|---|---|
| Repository (all standard tuning) | 93.6 → 93.6 | 93.7 → 93.7 | 74.1 → 74.1 | 69.8 → 69.8 |
| Local library | 72.9 → **75.8** | 80.6 → **82.9** | 69.3 → **71.1** | 71.1 → **72.9** |
| PDMX held out (all standard tuning) | 86.1 → 86.1 | 94.1 → 94.1 | 62.9 → 62.9 | 64.4 → 64.4 |

The three alternate-tuning pieces gain 13–21 points recall and 6–20 points rhythm; one piece
loses 2 points recall, one loses durations. Still open in step 2: per-bar consistency of the
voices with the bar length (that belongs with tuplets, the main rhythm gap), playability checks,
and reading "Capo N" / tuning text for the absolute pitch.

## Further deep-learning options (after steps 1 and 2)

State after the steps above: notes found 94 % (repository), 76 % (local library), 86 % (PDMX held
out); rhythm right 74 %, 71 %, 63 %. Fret digits are solved. What's left: bars whose voices don't
add up (19–42 % of bars: tuplets not read, beams from pixels, a guessed voice split), tab-only rows
timed from spacing alone (39 % of PDMX bars), and the ~20–30 % of real-world PDFs with neither a
text layer nor a usable music font (scans, LilyPond, printed web tabs), which rely on the pixel
rules.

Options, by expected gain:

1. **Rhythm model trained on symbolic data.** A small sequence model (< 1 M parameters, plain JS
   or ONNX) per bar: input what the pipeline sees (event positions, head kinds, stems, beam
   counts, rests, fret positions), output each note's duration, onset and voice. Trained on PDMX
   MusicXML (up to 254K public-domain scores — rhythm is rhythm, guitar or not) by simulating the
   pipeline's view with realistic noise (missed beams, missing rests, jittered spacing); then
   fine-tuned on real pipeline output from PDMX tab PDFs, where text fret positions line up
   exactly with MusicXML notes. Replaces the hand-written voice split and "estimated" logic;
   handles tuplets and tab-only rows (learning how MuseScore / Guitar Pro space notes by
   duration). No images or labelling needed.
2. **Learned music prior for the consistency layer.** A model of plausible guitar note sequences
   (fret, string, pitch, duration) trained on PDMX that scores alternative readings: misread
   frets, tuning offset, voice assignment, rhythm choices. Can be the same model as 1.
3. **Raster symbol and layout detector** for PDFs without a readable font. Pretrain on
   [DeepScoresV2](https://zenodo.org/record/4012193) (135 symbol classes, pretrained baselines;
   CC BY 4.0 per the ZHAW record — confirm on Zenodo), fine-tune on PDMX pages rendered to images
   and labelled from their own vector layer (font glyphs and paths) plus LilyPond renders. A
   staff/system detector next to it replaces the rule-based staff finder, which fails on unusual
   layouts and scans. Quick start: oemer's notation segmentation nets (check the licence).
4. **End-to-end system reader as a second opinion.** A Sheet-Music-Transformer-style model (one
   tab system image → token sequence) fine-tuned on PDMX system crops ↔ MusicXML. Not the main
   reader (no positions), but bars where it disagrees with the pipeline get flagged or decided by
   vote. ~20–40 M parameters, WebGPU. Full-page models such as LEGATO exist, but no open weights
   were confirmed.
5. **Play-along: learned note detection from the microphone.** The listener uses hand-tuned
   spectral features today. [Basic Pitch](https://github.com/spotify/basic-pitch) (Apache-2.0,
   TypeScript package and ONNX export) gives per-pitch onset probabilities that cope with chords;
   the follower can use them directly against the expected notes instead of fixed thresholds.
   Later a guitar-specific model (trained on public guitar audio + tab data such as GOAT).
   `test/playalong_bench.js` and the recorded takes measure the gain.
6. **Training tactics for all of the above.** Self-training where the vector layer and the pixel
   reader agree (more PDMX, Mutopia's public-domain LilyPond sources, public-domain scans);
   scan/photo degradation of renders for robustness; opt-in "fix this note" corrections in the
   app as labelled data, with the most uncertain bars asked first; calibrated confidence, so the
   app can mark uncertain notes and the consistency layer can weigh them. The local library stays
   validation-only.
7. **Low value now:** more digit-net work (solved); general vision-language models in the browser
   (large, slow, no positions); a large model as offline labeller only if hand labels become the
   bottleneck, and only on public-domain material.

Suggested order: 1, then 2 folded into it as the learned consistency layer, then 3 for font-less
PDFs; 5 in parallel (it only touches the play-along code); 4 only if 1–3 stop improving.

## Roadmap step 2, second part: printed capo, bar check, weighing the evidence

Four additions to `app.js`, each with its own switch for comparison:

- **Capo and tuning from the page text** (`printedTuning`): "Capo 2", "Capo. fret 5", "Capo II",
  "Drop D", "Tuning: D A D G B E", "Tune down 1/2 step", and Guitar Pro's list of the strings that
  differ ("1 = D", "6 = C"). This is the part the notation can't show (see step 2, first part).
  Where the page has it, the sound uses it; otherwise the estimated string differences. On the 12
  library pieces it matched the capo and tuning stored in every Guitar Pro file exactly. Notes
  now come out at their real pitch (validation finds transposition 0).
- **Bar check** (`repairVoice`, `?repair=off|triplets|all`): a voice whose values don't fill the
  bar is repaired by reading runs of three equal notes as **triplets**, but only where a printed
  "3" (text item or SMuFL tuplet digit) sits over or under the run (`tupletMarks`). Without that
  condition, and with the second repair (`?repair=all`: change one wrong value so the bar fits),
  rhythm *fell* on the repository (74.1 → 70.9 %): three equal notes or one changeable value
  often fit by chance. Only the marked-triplet repair is on by default.
- **Weighing the digit reader against the other evidence** (`bestFret`): instead of taking a
  runner-up digit only within a fixed margin, every readable digit is scored by its distance from
  the best match, whether it fits a notation head, and whether it is playable with the notes
  sounding with it.
- **Playability and duplicates** (`playable`, `tidyFrets`): no two numbers on one string at the
  same moment; on tab-only rows the playability term alone can switch a doubtful digit.

The last two change nothing measurable on the three sets — nearly every test PDF now has its fret
numbers as text, so there is nothing left to re-weigh; they matter for raster PDFs.
`?consistency=off` turns off the last three; the printed capo/tuning goes with `?tuning=off`.

| Weighted by reference notes | Recall | Precision | Rhythm | Durations |
|---|---|---|---|---|
| Repository | 93.6 → 93.6 | 93.7 → 93.7 | 74.1 → 74.1 | 69.8 → 69.8 |
| Local library | 75.8 → **80.5** | 82.9 → **87.5** | 71.1 → **76.6** | 72.9 → 72.7 |
| PDMX held out | 86.1 → 86.2 | 94.1 → 94.1 | 62.9 → **63.7** | 64.4 → 64.7 |

Most of the library gain is the printed tuning (the three alternate-tuning pieces now reach 92–99 %
recall); the marked triplets add rhythm on four library pieces and one PDMX score. No PDF got
worse except one piece's durations (44 → 35 %).

## Rhythm net (further option 1, first version)

**Training data without any labelling:** `ml/pdmx_rhythm.py` takes 288 six-string PDMX scores
outside every held-out set; `ml/rhythm.html` runs the real pipeline on each PDF, aligns its bars
with the MusicXML measures by their fret numbers (dynamic programming over bars; 9,210 of 12,046
bars aligned), and labels every event — the fret numbers at one x — with its true onset. That
gives 8,552 bars / 48,542 labelled events of exactly what the app sees, paired with the truth.

**Net** (`rhythmEvents`, `rhythmFeatures`, `runRhythmNet`, `decodeOnsets` in `app.js`): 19
features per event (x position and gaps, chord size, the matched heads' value, dots, beams and
stems, the rules' own onset and bar status, meter); four 1D convolutions over the bar's events
(dilations 1, 2, 4, 1, so each event sees the whole bar) and one output per onset on a 1/12-beat
grid (sixteenths and triplets). Decoding picks strictly rising onsets inside the bar with the
highest total log-probability. 338 KB, plain-JS forward pass, matches TensorFlow.js within 1e-5.
(TF.js has no gradient for dilated convolutions, so training writes them as shifted copies.)
`?rhythm=off` keeps the rules' timing.

On held-out training-split bars, events placed right:

| Bar, as the rules timed it | Net | Rules |
|---|---|---|
| estimated (voices don't add up) | **78.5 %** | 35.7 % |
| tab-only | **92.8 %** | 90.9 % |
| aligned | 70.7 % | 71.4 % |
| complete / repaired | 88 / 78 % | **98 / 97 %** |

So the app uses the net only for estimated and tab-only bars.

**validate.html**, weighted by reference notes (before → after):

| | Recall | Precision | Rhythm | Durations |
|---|---|---|---|---|
| Repository | 93.6 → **96.8** | 93.7 → **96.5** | 74.1 → **80.1** | 69.8 → 70.8 |
| Local library | 80.5 → **82.7** | 87.5 → **90.0** | 76.6 → 74.8 | 72.7 → 72.5 |
| PDMX held out | 86.2 → 86.7 | 94.1 → **95.8** | 63.7 → **67.9** | 64.7 → **70.9** |

(Recall and precision rise too because validation groups notes into events by onset.) Big
single gains: tab-only rows (64 → 100 %, 29 → 62 %, 36 → 70 % rhythm), TablEdit PDFs with
estimated bars (62 → 100 %, 63 → 90 %). Losses: the net learned MuseScore's spacing, and rhythm
drops on three Guitar Pro library pieces (83 → 69 %, 87 → 82 %, 54 → 42 %) and two PDMX scores
(61 → 33 %, 73 → 48 %).

Next for the rhythm net: more and more varied training data (all ~700 PDMX training scores,
LilyPond pieces from `ml/gen_pieces.py` with their known rhythm, other engravers' spacing), use
its confidence to decide per bar between net and rules, and predict durations, not only onsets.

## Rhythm net, second version: more data, trained in Python

**Workflow moved out of the browser** (the TF.js page was slow when hidden and crashed on the
larger build): `ml/rhythm_extract.py` drives the installed Chrome headless with Playwright and
runs the app's own pipeline on each piece in a fresh page (809 pieces in 3.6 minutes, 6 workers;
restartable); `ml/rhythm_train.py` trains the same network in PyTorch and exports ONNX;
the app runs it with onnxruntime-web (WebAssembly, loaded only when the model exists), in a
second timing pass because inference is asynchronous. `ml/validate_headless.py` runs
validate.html without a window.

**Data:** all PDMX training scores up to 12 pages (409, was 288) and 400 generated LilyPond
pieces whose JSON now records each note's bar and onset (`ml/gen_pieces.py`).

On held-out PDMX bars (10,626 events), onsets right:

| Bar, as the rules timed it | Rules | Net, PDMX only | Net, PDMX + LilyPond |
|---|---|---|---|
| estimated | 32.8 % | 71.4 % | **77.3 %** |
| tab-only | 71.6 % | 84.3 % | **89.9 %** |
| aligned | 76.4 % | 78.3 % | 78.6 % |

The LilyPond pieces add about 6 points where the net is used.

**validate.html**, rhythm weighted by reference notes (first version → PDMX only → PDMX + LilyPond):
repository 80.1 → 79.6 → 79.9 %, local library 74.8 → 74.4 → **76.3 %**, PDMX held out
67.9 → 68.7 → **68.8 %**; recall and precision within ±0.3 points. The PDMX + LilyPond model
is the one in `ml/model/rhythm-net.onnx`.

So more data raised the net's accuracy on its own bars by 6–13 points, but end to end the gain
is small (+1.5 points rhythm on the library, +0.9 on PDMX, −0.2 on the repository). The net only
times estimated and tab-only bars, and on the validation PDFs much of the remaining rhythm error
lies elsewhere: bars the rules call complete or aligned but get wrong, meter detection, and
durations. Next: let the net also judge the rules' "complete"/"aligned" bars by its confidence,
predict durations, and add engravers other than MuseScore and LilyPond (Guitar Pro, TablEdit
spacing) to the training data.
