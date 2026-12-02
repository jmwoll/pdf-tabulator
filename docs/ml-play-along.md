# ML play-along: a learned score follower

Status: design note (branch `ml-play-along`), December 2026. Nothing implemented yet.

## The task

The follower keeps a state:

- **the score**: the whole piece as extracted (`score.performance`, repeats played out),
  grouped into events by `playAlongEvents` (beat, pitches; each note also knows its tab
  string and fret);
- **the cursor**: a position in the score in beats of playing order, starting at 0
  (the start of bar 1), plus the tempo it is moving at.

Audio comes in (microphone, ~86 blocks/s), and after each block the follower updates the
cursor. The caret on the page is drawn from the cursor.

Today this is `createFollower` in `app.js`: hand-written onset detection (spectral flux) and
pitch salience, a dynamic-programming alignment of onsets with events, and about twenty
hand-tuned constants for tempo, rushing, dragging, warm-up and caret gliding
(`FAST`, `SLOW`, `WARM_BARS`, `BAR_STEP`, `CATCH`, `BACK_AFTER_S`, …). The recent commits are
mostly about tuning those. The idea here is to learn that behaviour from data instead.

## Where ML can help, and where smoothness actually comes from

The current follower fails in three ways, and they have different causes:

1. **Hearing**: onsets that don't show up as flux peaks (hammer-ons, pull-offs, slides,
   ties, a restruck note under ringing strings), chords that are strummed, noise counted as
   notes. That is perception, and learned audio models are much better at it than flux + a
   harmonic sum.
2. **Deciding**: which of several similar passages the player is in, whether a silence is a
   pause or a missed onset, how fast the tempo may change. Today those are constants found
   by trial on five takes. A model trained on thousands of simulated performances learns
   how players actually move through a score.
3. **Showing**: the caret jumps or stalls when the decision changes its mind.

A network that outputs "event 143" per frame is *not* smoother by itself: it can flicker
between candidates just like the DP. Smoothness has to be built in: the model predicts a
**position and a velocity** (beats per second), is **trained with a penalty on jerky motion**,
and a thin deterministic layer turns (position, velocity, confidence) into the caret. With
that, the claim holds: the learned follower should be smoother *because it is less often
wrong* and because it knows how confident it is, not because a net is smooth by nature.

## The architecture: listen – attend – track

```
 microphone ─► log-frequency spectrogram ─► AUDIO ENCODER (causal) ─► a_t   (128-d per frame)
                                                                       │
 score events ─► SCORE ENCODER (once, at load) ─► s_1 … s_M (128-d)    │
                                   │                                   ▼
                                   └── window around cursor ─► TRACKER (causal, recurrent)
                                                                       │
                       cursor (beat), velocity (beats/s), confidence ◄─┘
                                                                       │
                     low confidence for a while ─► GLOBAL RE-LOCALISATION (search whole score)
```

### 1. Audio front end (fixed DSP)

Log-magnitude STFT, 2048-sample window, hop 441 at 44.1 kHz (10 ms, 100 frames/s), mapped
to 3 bins per semitone from E2 to C7 (~170 bins), plus a spectral-flux channel and RMS.
It must give the same numbers in Python (training) and in the browser. Two ways:

- implement it in both and check equality, as `train.html` does for the digit net; or
- put the STFT inside the ONNX graph (opset 17 `STFT` + a fixed matrix), so the model takes
  raw samples and there is one implementation. Check first that onnxruntime-web's WASM
  backend runs `STFT` fast enough.

### 2. Audio encoder (causal)

A small causal CNN (5 layers, dilations 1-2-4-8-1, about 0.3 s receptive field) followed by a
GRU (192 units), giving a 128-d embedding `a_t` per frame. It never looks ahead, so the
latency is one hop plus one block.

Two **auxiliary heads**, trained jointly and free from the synthetic data: frame-level
**onset** (did a note start in this frame) and **multi-pitch** (which of the 49 guitar
pitches E2–E6 sound). They make the embedding learn to hear notes, can be checked on their
own (onset F1, pitch F1 against the flux detector), and give a natural first deliverable
(see the plan below).

### 3. Score encoder (once per piece)

One token per event: multi-hot of its pitches (49 guitar pitches) and their pitch classes
(12), number of notes, duration and time to the previous/next event in beats, position in the
bar, downbeat flag, and string/fret where known (a note on a wound string sounds different,
and a fret that moves is a likely slide/hammer-on). Rests become tokens too. A 4-layer
transformer with local attention (±32 events) and relative positions turns them into
`s_1 … s_M`. It runs once when the PDF is loaded, so its cost doesn't matter.

**Tuning shift** (E♭ tuning, drop tuning, capo): pitch inputs are rolled by the shift. As
today, the follower can try a few shifts (−3…+5) during the first seconds; the encoder is
cheap enough to encode the score once per shift. After lock-on only the winning shift is
kept. The model is also trained with shifted audio so a wrong shift looks wrong.

### 4. Tracker (causal, per frame)

The state is a GRU hidden vector plus the explicit cursor `b` and velocity `v`. Every frame:

1. Take the score window around the cursor: the events from 8 beats before `b` to 16 beats
   after it (with the cursor's offset into each event as a feature).
2. Cross-attention from `[a_t; h_{t−1}]` to that window gives a **pointer distribution** over
   the window's events plus a fractional offset into the event (where between this event
   and the next the player is).
3. Heads: **position** (expected beat under the pointer), **velocity** (beats/s),
   **confidence**, and **lost** (the player is not in this window at all).
4. The GRU updates with the attended score context, so it remembers e.g. that the last bar
   was played slowly.

Because the window moves with the cursor, the tracker's cost does not grow with the length
of the piece, and similar passages far away can't pull it.

### 5. Global re-localisation

When `lost` stays high for ~1 s (the player jumped, started somewhere else, or the extracted
score missed a repeat sign), the last ~4 s of audio embeddings are matched against all score
embeddings: a DP like today's alignment, but with the learned similarity `a_t · s_j` instead
of `pitchFit`. The best match resets the cursor. The same search runs at the start, which
also gives the README's goal "start playing from any position" for free (today play-along
always starts at bar 1).

### 6. Caret

The caret follows the predicted (position, velocity) with a critically damped spring: it
moves at the predicted velocity, closes position gaps over ~0.3 s, and only jumps when
re-localisation fires with high confidence (then it slides there quickly, as now). This keeps
the existing contract of `beatAt(t)`.

### Size and speed

About 1 M parameters in all (~2 MB as ONNX, fp16 smaller). The per-frame part (encoder step +
tracker step) is roughly 1–2 M multiply-adds, i.e. well under a millisecond in WASM, run
every 10 ms (or batched every 4 frames). The app already loads onnxruntime-web for the rhythm
net (`ORT_CDN` in `app.js`). The recurrent state is carried between calls as explicit
inputs/outputs.

### Fitting it into the app

`createMlFollower(events, options)` returns the same `{ onFrame, beatAt, targetAt, state }`
as `createFollower`, selected with `?follow=ml`. Then `followOffline`, `test/take_bench.js`
and `test/playalong_bench.js` compare both followers on the same audio without changes.

### Training objective

Per frame, with the true continuous beat `b*` and true tempo known from the renderer:

- cross-entropy of the pointer against the true event (soft label split between the event
  and the next by `b*`'s fraction),
- L1 on position, L1 on log velocity,
- BCE on `lost` (true when `b*` is outside the window),
- onset and multi-pitch BCE (auxiliary),
- a smoothness term: penalty on the second difference of the predicted position, and an
  extra penalty for backward motion that the true path doesn't have.

**Exposure bias** is the main training trap: at run time the window is centred on the
model's own (sometimes wrong) cursor. So train on rollouts: run the tracker on its own
predictions (scheduled sampling), and start sequences from deliberately wrong cursors
(±0.5 to ±8 beats, sometimes a different similar passage) so it learns to correct itself
and to say `lost`.

## Training data: what we have

| Source | What | Count | Audio? | Use |
|---|---|---|---|---|
| `ml/data/pdmx/mxl.tar.gz` | PDMX MusicXML, all instruments | 254,077 scores | no | symbolic pre-training (parts moved into guitar range) |
| … of which with a guitar track | from `PDMX.csv` `tracks` (programs 24–31) | 4,446 (3,437 without licence conflict, 1,322 guitar only), ~227 h at notated tempo | no | main symbolic set |
| `ml/data/pdmx_rhythm_all/`, `pdmx_val/` | PDMX tab scores: PDF + MusicXML | 409 train pairs, 26 validation | no | **extracted score ↔ true score** pairs |
| `ml/data/pieces/`, `ml/data/lily_rhythm/` | generated LilyPond pieces with per-note string, fret, bar, onset | 300 + 400 (unlimited via `gen_pieces.py`) | no (LilyPond writes MIDI) | exact labels, tab-specific material |
| `example_tabs/` | 23 LilyPond pieces, PDF + MIDI | 23 | 1 (`ode_to_joy.wav`, synthetic) | smoke test |
| `test/pdf_to_midi/` | real-world TablEdit PDFs + MIDI | 11 PDFs | 3 MP3 renders | test |
| `additional_guitar_lib/` (local only) | Guitar Pro / TuxGuitar files | 8 `.gp`, 5 `.gpx`, 10 `.tg`, 12 PDF↔reference pairs | — | real guitar arrangements with articulations |
| `additional_guitar_lib/` (local only) | recordings matching files we have as scores: fingerstyle videos with a `.gp` of the same arrangement (Tears in Heaven, Wish You Were Here, So Sick, Numb), Justin Johnson tab-sync videos, the user's own recordings (`recs_2025/`) | ~10 recordings | **real** | real-audio validation, small fine-tuning |
| `test/take*.wav` | the user's play-along takes with their PDFs | 6 takes, 5 pieces (~10 min) | **real** | the benchmark (`take_bench.js`) |

Tools on this machine: PyTorch 2.8 with MPS, onnx/onnxruntime, Playwright (headless Chrome
runs the app's pipeline: `ml/rhythm_extract.py`), LilyPond, ffmpeg, and one General MIDI
SoundFont (`MagicSFver2.sf2`, from the TuxGuitar app). No FluidSynth yet
(`brew install fluid-synth`).

So: **plenty of scores, almost no labelled audio.** That is exactly the case for rendering
audio from the scores. Every rendered take comes with a perfect frame-by-frame label (the
beat the renderer was at), which no recording ever has.

## Bootstrapping the data

### Step 1: a performance (score → what the player does)

Start from the true score (MusicXML, LilyPond JSON, Guitar Pro), unroll repeats, and
simulate a player:

- **tempo curve**: base tempo 50–160 bpm; slow drift (±10 % over a few bars), rubato
  phrases, ritardando at the end, fermatas, occasional hesitation before a hard bar, a few
  pauses of 1–5 s;
- **timing**: per-note jitter (σ 10–40 ms), chords strummed over 10–60 ms either way;
- **mistakes**: 2–10 % notes left out, 1–5 % wrong or extra notes, now and then a bar
  played again (restart after a slip), a bar skipped, stopping and restarting a few bars
  back, starting somewhere in the middle;
- **articulation**: from tab data where we have it (hammer-on, pull-off, slide, let ring,
  palm mute), otherwise sampled; notes ring until their string is struck again or the
  tab says otherwise (that is how a guitar sounds, unlike MIDI durations).

The label is the true score beat as a function of time, including the restarts and jumps.

### Step 2: audio (performance → sound)

Several renderers, so the model can't learn one synth's quirks:

1. **A string-aware plucked-string synth in Python**: extended Karplus–Strong per string
   (we know the string from the tab: string, fret, pluck position, damping by string gauge),
   coupling between strings (sympathetic ringing), convolution with a few guitar body
   impulse responses. Cheap enough to render on the fly during training.
2. **SoundFonts via FluidSynth**: `MagicSFver2.sf2` now; add more free GM SoundFonts with
   nylon and steel guitars (check each one's licence).
3. The app's own Karplus–Strong (`sample()`), for comparison with `playalong_bench.js`.

### Step 3: the room and the microphone

Room impulse responses (small rooms, near and far mic), laptop/phone microphone EQ and band
limits, automatic gain/compression, background noise (fans, traffic, speech, a TV),
the player counting in or talking, and global detune of ±30 cents plus the tuning shifts
(−3…+5 semitones) the follower must detect.

### Step 4: the score the model sees

At run time the model doesn't get the true score, it gets the **extracted** one, with
missing notes, wrong rhythms (rhythm is 60–100 % right on real PDFs) and sometimes a missed
repeat sign. Train on that:

- **Real extraction errors**: for the 409 PDMX tab pairs, the LilyPond pieces and the local
  library pairs, run the app's pipeline on the PDF (the Playwright setup of
  `rhythm_extract.py` already does this and aligns extracted bars with MusicXML measures).
  The audio is rendered from the **true** MusicXML (what a player actually plays); the model
  gets the **extracted** `score.performance`; the label maps true time → extracted beat via
  the bar alignment (inside a bar, by note matching, falling back to linear).
- **Simulated extraction errors** for the large symbolic set: drop/insert notes, perturb
  rhythms within a bar (keep bar length), wrong frets/octaves, drop a repeat.

### Step 5: real audio, for checking (and a little fine-tuning)

Synthetic → real is the main risk, so real takes are the yardstick, never trained on in
their first version:

- the six takes in `test/` (and every new take saved with `saveTake()`);
- the fingerstyle videos in the local library that have a matching `.gp` file, the
  tab-sync videos, and the user's own recordings.

Their labels come from an **offline** alignment (the whole recording, both directions,
plus the learned audio encoder once it exists), checked by hand on a timeline, which is far
easier than following live. These recordings are copyrighted or private: kept local, like
`additional_guitar_lib/`, never committed.

### How much

A first target: ~5,000 pieces × 3 renderings × ~2 min ≈ 500 h of simulated takes, rendered
on the fly in the data loader (features at 170 × 100 fps fp16 would be ~120 GB for 500 h, so
cache only a ~50 h fixed validation set). That is enough for a 1 M-parameter model; the
digit and rhythm nets got good results from far less.

## Measuring it

`test/take_bench.js` already measures what matters, so it stays the yardstick, with both
followers on the same audio:

- mean |caret − true| in beats, share within 1 beat, max error;
- backward travel and jumps (> 1.5 beats within 0.25 s): the "smoothness" numbers;
- new: time to lock on after the first note, time to recover after a skipped/repeated bar,
  and jerk (mean |second difference| of the caret).

Plus the same on a held-out synthetic set (pieces never trained on, renderers held out),
broken down by mistake type.

## Plan

1. **Data generator + benchmark.** `ml/play_render.py`: performance simulator, the
   string-aware synth, FluidSynth, augmentation; writes audio + per-frame labels. Run the
   current `createFollower` on it (headless, via `followOffline`) for a baseline across
   hundreds of pieces instead of five takes. That alone will show where the hand-written
   follower breaks.
2. **Audio encoder with onset + pitch heads**, used *inside the existing DP*: learned onsets
   and pitch fit replace flux and `pitchFit`. Small, measurable, and an early win on
   hammer-ons, slides and noise.
3. **Score encoder + tracker**, trained on rollouts; `createMlFollower` behind `?follow=ml`;
   compare on synthetic and real takes.
4. **Re-localisation and starting anywhere.**
5. **Fine-tune** on a few labelled real recordings, check again on the held-out takes.

Each step is useful on its own, and step 2 tests the synthetic → real gap early, before the
larger tracker is built on top of it.

## Step 1 result: simulated takes and a baseline for the current follower

Built: `ml/play_render.py` (player simulation + guitar synthesis + room/mic/noise),
`ml/play_bench.py` (`scores`: extract scores headless; `bench`: run `createFollower` on every
take), `ml/follow.html` + `ml/follow_data.js` (the headless page). How to run them:
[`ml/README.md`](../ml/README.md).

For this first benchmark the takes are rendered from the **extracted** score, so the true
position is exact in the follower's own beats: it measures the follower alone, not the
extraction (rendering from the true MusicXML comes with the training data, step 4 of
"Bootstrapping the data").

**Data:** 218 PDFs (23 `example_tabs`, 17 `test/`, 19 PDMX validation, 80 generated
LilyPond pieces, 80 PDMX tab scores), one take per level each, 654 takes, up to 150 s,
~20 h of audio. Rendering: 5.5 min on 8 cores; the benchmark: 4 min on 6 headless Chromes.
The synthesis is in tune (within 1 cent from E2 to E6).

Levels: **clean** = steady tempo, no mistakes. **natural** = tempo drift, rubato, jitter,
strums, hesitations, 2 % notes left out, 1 % extra notes, 8 % legato notes, tuning shifted in
20 % of takes, and the follower is given a rough tempo (or the app's default 100). **hard** =
more of all that, plus pauses of 1–4 s, 3 % wrong notes, bars broken off and started again
(3 % of bars), skipped bars (1 %).

| Level | Takes | Mean error (beats) | Median error | Within 1 beat | > 4 beats off | Lock-on (median) | Recovery after a jump (median) | Caret jumps / min | Shift found |
|---|---|---|---|---|---|---|---|---|---|
| clean | 218 | 0.64 | 0.04 | 96 % | 1 % | 0.9 s | — | 0.1 | 99 % |
| natural | 218 | 1.23 | 0.07 | 92 % | 3 % | 1.0 s | — | 0.2 | 98 % |
| hard | 218 | 3.18 | 0.21 | 70 % | 15 % | 1.3 s | 6.4 s | 0.5 | 98 % |

(Per set in `ml/data/play/bench-baseline.tsv`; the generated LilyPond and `test/` pieces are
the easiest, the 80 PDMX scores the hardest: within 1 beat 94 / 89 / 63 %.)

What this shows about the hand-written follower:

- **When the player plays the score, it works**: median error 0.04–0.07 beats, lock-on in
  about a second, and the tuning shift is found in 98 % of takes. The set tempo barely
  matters (the warm-up finds it): with the default 100 more than 20 % off the real tempo,
  within 1 beat is 81 %, the same as with a tempo set within 15 %.
- **Jumps are its weak spot.** Hard takes without restarts, skips or pauses: 79 % within 1
  beat; with one or more restarts or skips: 63 %, 21 % of the time more than 4 beats off, and a median 6.4 s to
  recover. The forward-only rules (a cost for going back, the steady tempo after the
  warm-up) are what keeps it smooth, and also what keeps it from following a player who
  starts a bar again. Pauses alone are handled (82 %).
- **The mean is dominated by takes where it gets lost for good**, not by small errors
  (median 0.04 vs mean 0.64 even when clean). The worst clean/natural takes: very dense
  passages (arpeggios faster than the 70 ms onset gap: 379 onsets for 1,042 notes), a
  tuning shift detected wrong (−2, −3, +5 for a guitar in standard tuning), and the tempo
  locking at half the real one.
- **Long pieces are harder**: within 1 beat 82 % under 150 events, 73 % at 400 or more.
- An ML follower has to beat this mostly on **recovery** and on **not getting lost**; on
  clean playing there is little left to win in accuracy, only in smoothness.

**Realism check (synthetic vs real audio).** The same follower on the six real takes in
`test/` and on simulated takes of the same pieces: on real takes, 2–39 % of detected onsets
match no score event (39 % and 35 % on the two Gymnopédie takes, 4 % on Wonderful
Tonight); on simulated takes 0–15 %. Real audio has many more onsets that are not notes of
the score (fret noise, string squeaks, sympathetic ringing, the player's own variations).
So the simulated takes are still **too easy**, and the numbers above are an upper bound on
what the follower does with a real guitar. Next for the renderer: string and fret noise,
squeaks on position shifts, buzz, muted ghost notes, more uneven dynamics; then compare
again, until the unmatched-onset rate and onset density look like the real takes.

Also next: label the real takes (offline alignment, checked by hand) so they get the same
metrics; replace the "accel" column (mean |second difference| of the caret, which mostly
reflects the caret's per-frame stepping) by jerk on a smoothed trace; render from the true
MusicXML with the extracted score as the model's input.

## The current follower on real recordings

`ml/play_real.py` runs the (hand-written) follower on real recordings of a tab: the six
play-along takes in `test/` and ten videos from the local library whose PDF is the tab being
played (four Kenneth Acoustic fingerstyle arrangements, six Justin Johnson pieces).

**Where the player really is** comes from two independent offline alignments: (1) DTW of
per-semitone pitch + onset features of the recording against a rendering of the extracted
score (tuning in cents and capo/shift estimated first; tempo within ½–2× of the reference;
free start, so talking before the music is skipped; free end, so a take may stop early), and
(2) the onset alignment `test/take_bench.js` uses (dynamic programming over the whole
recording). The follower is only scored where the two agree within a beat ("trusted"). On the
takes they agree for 57–98 % of the time; they find the same tuning and start (within
0.1 s). These labels are automatic, not checked by hand, and (2) shares the follower's onset
detector, so the trusted parts may favour the follower a little.

Within 1 beat / more than 4 beats off, over the trusted time, with the tempo the player
plays at set (setting the app's default 100 instead changes nothing):

| Recording | Trusted | Within 1 beat | > 4 beats off |
|---|---|---|---|
| take: Wonderful Tonight (E♭ tuning) | 98 % | 99 % | 0 % |
| take: Oktober (two takes) | 57 / 94 % | 91 / 87 % | 0 % |
| take: Un día de noviembre | 80 % | 89 % | 0 % |
| take: Gymnopédie (two takes) | 69 / 76 % | 55 / 70 % | 12 / 4 % |
| video: Tears in Heaven | 96 % | 86 % | 4 % |
| video: Case of Gone | 73 % | 81 % | 4 % |
| video: Midnight Groove | 84 % | 63 % | 15 % |
| video: Blues Escape (12 min) | 74 % | 57 % | 15 % |
| video: Spanish Shadows | 78 % | 46 % | 37 % |
| video: Wish You Were Here | 92 % | 44 % | 43 % |
| video: Blackwood Lullaby | 75 % | 41 % | 40 % |
| video: Numb | 69 % | 32 % | 61 % |
| video: So Sick | 84 % | 29 % | 71 % |
| video: Hurt (Musicnotes PDF; the video is another arrangement) | 29 % | 45 % | 31 % |

Takes: 82 % within 1 beat on average; videos: 52 %. Simulated takes (step 1) said 92 % for a
player "having a good day": they are far too easy, as the onset check already suggested.
(`sosick_edit.pdf` didn't align: wrong tuning found, 14 % trusted; left out.)

**Why the videos fail: bars that aren't there.** On So Sick, Numb and Wish You Were Here
the follower is exact for the first 50–170 s, then falls behind and never catches up. The
extracted scores have more bars than the Guitar Pro files of the same arrangements (So Sick
81 vs 76, Numb 97 vs 85, Wish You Were Here 83 vs 75; Tears in Heaven 91 vs 91, and that is
the video that works), and none of the scores has repeats. The extra bars are slivers about
6 % of a bar wide with no notes, between a bar line and a **strum arrow** (or an arpeggio
line) drawn through all six strings, which was read as a bar line too: an empty 4-beat bar.
An arrow in the middle of a bar split it in two. The player passes a sliver in no time; the
follower expects 4 beats at a steady tempo, won't jump ahead, and loses 4 beats at every
one. Relaxing the follower's rules barely helped: without the tempo hold the videos got worse
(44 % instead of 52 %), with a much cheaper jump ahead slightly better (55 %), and So Sick
and Numb didn't change at all.

**Fixed in the extraction** (`detectBars` / `mergeSlivers` in `app.js`): a full-height
stroke that widens into a head on both sides and tapers to a tip where it ends (above the
top string, below the bottom one, or between the outer two strings) is an arrow, not a
bar line (kept as `staff.strokes`, its columns still hold no fret digits); an empty bar
narrower than 3 string spacings joins its neighbour; an empty first bar much narrower than
the row's other bars is the label area (clef) followed by an arpeggio line. The tests that
keep real bar lines: a bar line joining the notation staff runs on past the widening (a
tie crossing it), and fret numbers touching a bar line end as wide as they are (no taper).
Bar counts now match the Guitar Pro files: So Sick 75 vs 76, Numb 85, Wish You Were Here
75, Tears in Heaven 91. `validate.html`: 9 of 65 PDFs change, rhythm equal or better on all
(Let Her Go +4 points, Numb, Wish You Were Here +2, others +1 or ±1 duration), recall and
precision unchanged.

The follower on the videos after the fix (takes unchanged, 82 %):

| Video | Within 1 beat (before → after) | > 4 beats off |
|---|---|---|
| So Sick | 29 → **81 %** | 71 → 8 % |
| Wish You Were Here | 44 → **85 %** | 43 → 0 % |
| Blackwood Lullaby | 41 → **65 %** | 40 → 11 % |
| Blues Escape | 57 → 64 % | 15 → 9 % |
| Tears in Heaven | 86 → 86 % | 4 → 4 % |
| Case of Gone | 81 → 74 % | 4 → 11 % |
| Midnight Groove | 63 → 62 % | 15 → 14 % |
| Spanish Shadows | 46 → 46 % | 37 → 36 % |
| Numb | 32 → 30 % | 61 → 63 % |
| Hurt (other arrangement) | 45 → 62 % | 31 → 5 % |
| **Mean** | **52 → 66 %** | **32 → 16 %** |

Case of Gone's only bar change is correct (a strum arrow that split bar 33); why it lost 7
points isn't clear yet. Numb now has the right bars but still fails, for a different reason:
the follower's alignment finds the right place (its final alignment has beat 132.5 at 72 s,
truth 132), but live it chooses a position behind, because it penalises positions far ahead
of where its own (too slow, ♩96 vs ♩110) tempo says the player is, and being behind keeps
the tempo slow. With that penalty much cheaper (`AHEAD` 0.2 → 0.02), Numb goes to 58 % and
the videos to 70 % (takes 82 → 81 %, Gymnopédie 2 −3, Hurt −11); not changed yet.

Other failures: the tuning shift found wrong (Hurt: −3 vs −1), and the Gymnopédie takes,
whose onsets are 35–39 % unmatched.

For the ML follower this means: train with extraction errors in the score (empty and split
bars, missed or extra repeats) and with real-sounding audio, and judge it on these
recordings, not only on simulated takes.

## Making the simulated takes realistic

The real recordings showed the simulated takes were far too easy (92 % within 1 beat for a
"natural" player, against 66–82 % on real recordings). Two things were missing.

**1. What is played is not what was extracted.** A real player plays the true music, and
the follower gets the extracted score. The simulation used to play the extracted score
exactly. Now, at the rates `validate.html` measures for real tabs (about 83 % note recall,
85–94 % precision, rhythm about 75 % right): 20 % of events come with a note the score
lacks, 8 % of score notes aren't played, 30 % of bars have a different true rhythm (the
events move within the bar; the truth still says which score event the player is at),
5 % of notes are at another pitch than the score says. In 35 % of takes the player plays
percussively: hits on the backbeat, like the X dead notes fingerstyle tabs print, which
the extraction doesn't read.

**2. A guitar makes more than notes.** Per-string detuning, squeaks when the hand moves 4+
frets (50 %) and now and then otherwise, thumps when a ringing string is damped, fret
buzz, open strings ringing along with notes of their pitch class, percussive ghost hits
(muted strums, body taps), more uneven dynamics (louder bass), more legato in fast
passages, and a few notes tried before the piece starts.

Real recordings differ a lot in how much happens besides the score (2–44 % of detected
onsets unmatched), so every simulated take gets its own factor ×0.5…×3 on those rates.

**Calibration** (`ml/play_calibrate.py`): simulated takes of the same pieces as the 16 real
recordings, at their tempo and tuning, followed by the same follower:

| | Unmatched onsets (real / simulated) | Onsets per score event | Within 1 beat |
|---|---|---|---|
| before, takes | 17 % / 3 % | 1.11 / 0.97 | 82 % / 99 % |
| before, videos | 17 % / 1 % | 0.99 / 0.93 | 66 % / 98 % |
| now, takes | 17 % / 14 % | 1.11 / 1.13 | 82 % / 71 % |
| now, videos | 17 % / 10 % | 0.99 / 0.97 | 66 % / 85 % |

Onsets per event now match; unmatched onsets nearly. Per group the follower's accuracy
is off in opposite directions (simulated takes a bit harder than yours, simulated videos
easier than the real ones); heavy reverb (as in produced videos) lowers the videos' 85 %
to 82 % but doesn't explain the rest. That needs listening, and the real labels checked
by hand (below), not more guessing.

**The simulated benchmark again** (the same 218 PDFs, extraction with the bar fix, takes
rendered anew; `ml/data/play/bench-v2.tsv`):

| Level | Within 1 beat (before → now) | > 4 beats off | Median error (beats) | Lock-on |
|---|---|---|---|---|
| clean | 96 → 96 % | 1 → 1 % | 0.04 | 0.8 s |
| natural | 92 → **66 %** | 3 → 17 % | 0.07 → 0.35 | 1.0 → 2.0 s |
| hard | 70 → **39 %** | 15 → 38 % | 0.21 → 1.60 | 1.3 → 4.3 s |

"Natural" now lands where the real recordings are, so this benchmark (and later the
training data) is a fair test. It also leaves much more for an ML follower to win than the
old one suggested.

## Checking the real labels by hand

`ml/review.js` (open `index.html?review=<name>` from `ml/serve.py`): the recording plays
with the caret where the automatic alignment says the player is. Clicking where the player
really is adds a correction (the alignment's points within 1.5 s give way); Save writes
`ml/data/play/real/<name>.review.json`. `play_real.py` and `play_calibrate.py` then use the
corrected positions as the truth and score only the stretches listened to. Suggested first:
So Sick, Tears in Heaven, Numb, and two of your takes.

## Plan step 2: the onset net inside the current follower

The deciding experiment: does a net trained only on simulated takes hear real guitars
better than the hand-written detector?

**The net** (`ml/onset_train.py`, `ml/model/onset-net.onnx`, 670k parameters, 2.7 MB): input
124 log-frequency bands (two per semitone from MIDI 38) that the app's analyzer now computes
for every 11.6 ms frame (`createAnalyzer`, `f.fb`; the same in `ml/onset_features.py`,
within 0.003). Three 2-D convolutions over (band, frame), pooled over bands, then causal
dilated 1-D convolutions over frames. It looks 2 frames (23 ms) ahead and about 0.4 s back.
Per frame: a note of each pitch (MIDI 36–95) starts (`on`), sounds (`fr`), some note starts
(`g`). Squeaks, thumps, buzz, percussive hits and sympathetic strings are in the training
audio but not in the labels. Input gain varies by −30…+20 dB in training.

**Data** (`ml/onset_data.py`): 1,888 simulated takes (two per piece, clean/natural/hard
15/55/30 %) of the 949 pieces the benchmark doesn't use (329 PDMX tab scores, 620 generated
LilyPond pieces), 28.5 h, stored as features and labels. 20,000 steps on the laptop GPU
(32 min). Held-out simulated takes: onset F1 0.87 (precision 0.91, recall 0.83), note
(pitch and time) F1 0.70.

**In the follower** (`createFollower(..., { net: true })`, `followOfflineNet`): onsets are
peaks of `g` over 0.5 (50 ms apart), judged 3 frames later instead of 7, with `on` (and a
little credit for `fr`) as the pitch evidence instead of the harmonic sums. With the net the
follower may jump ahead cheaply (`AHEAD` 0.02 instead of 0.2) and has no drag penalty: its
evidence is good enough, and those rules kept it stuck behind after a wrong early tempo
(Tears in Heaven: the extraction puts the opening pickup a bar before the first downbeat,
the follower estimated twice the tempo and sat at beat 7 for 60 s). The same relaxation
makes the flux follower slightly *worse* (72 → 70 %), so it belongs with the net.

**Onsets** on the benchmark's simulated natural takes (true onsets known, within 50 ms):
flux precision 84 %, recall 72 %, F1 77 %; net 94 %, 90 %, **92 %**.

**Simulated benchmark** (`bench-net2.tsv`, same takes as `bench-v2.tsv`):

| Level | Within 1 beat: flux → net | > 4 beats off | Median error (beats) | Caret jumps / min |
|---|---|---|---|---|
| clean | 96 → 99 % | 1 → 0 % | 0.04 → 0.01 | 0.1 → 0.0 |
| natural | 66 → **94 %** | 17 → 1 % | 0.35 → 0.11 | 2.0 → 0.4 |
| hard | 39 → **66 %** | 38 → 20 % | 1.60 → 0.30 | 3.1 → 1.1 |

**Real recordings** (the decisive test; the net never heard a real guitar):

| Recording | Flux | Net |
|---|---|---|
| take: Wonderful Tonight | 99 % | 99 % |
| take: Oktober / Oktober 2 | 91 / 87 % | **100** / 87 % |
| take: Gymnopédie / Gymnopédie 2 | 55 / 70 % | **96 / 87 %** |
| take: Un día de noviembre | 89 % | 60 % |
| So Sick | 81 % | **98 %** |
| Numb | 30 % | **78 %** |
| Tears in Heaven | 86 % | 85 % |
| Wish You Were Here | 85 % | 74 % |
| Midnight Groove | 62 % | **94 %** |
| Blackwood Lullaby | 65 % | **87 %** |
| Blues Escape | 64 % | 51 % |
| Case of Gone | 74 % | **90 %** |
| Spanish Shadows | 46 % | **87 %** |
| Hurt (other arrangement) | 62 % | 62 % |
| **Takes / videos / all** | **82 / 66 / 72 %** | **88 / 81 / 83 %** |

More than 4 beats off: 11 → 7 % of the time. So yes: trained on simulated takes only, the
net transfers to real recordings, and the follower gets clearly better, most on the videos
where the flux detector struggled (dense fingerstyle, percussion, legato).

Still worse with the net: Un día (60 %), Wish You Were Here (74 %), Blues Escape (51 %).
In all three the alignment again loses the place early or locks to double tempo; the net's
pitch evidence there looks right. That is the hand-written decision layer (tempo estimate,
when to trust a jump) — what the tracker (plan step 3) is meant to replace.

**Not done yet: live use.** The net runs only offline (`followOfflineNet`, benchmarks). Live,
it has to run in chunks as audio comes in: about 53 ms of compute per 93 ms of audio in
onnxruntime-web on one thread (it recomputes 40 frames of context each time), so it needs
some trimming (keep intermediate results, a slimmer first layer, or WASM threads) before
`?onsets=net` in the app is worth turning on. Training audio is 44.1 kHz; a 48 kHz
microphone makes frames 9 % shorter, which the net hasn't seen yet.

## The onset net live

**What made it look slow: a measuring mistake.** The "53 ms per 93 ms of audio" above came
from a test that fed 50-frame windows through the offline runner with a chunk size of 8,
so every window ran 7 times. Measured properly in onnxruntime-web (one thread, as the app
runs it): a run costs about 0.6 ms of fixed overhead plus 63 µs per input frame (1 frame:
0.64 ms; 16: 1.1 ms; 50: 3.5 ms; 1,024: 64 ms). The net is about 1.6 M multiply-adds per
frame, mostly the second and third convolutions (0.48 M each) and the dilated layers
(0.44 M).

**Options considered:**

| | Cost on one core | Work |
|---|---|---|
| A. Sliding window: every 4 frames, run on 4 new + 40 context + 2 ahead | ~7 % | small; same result as offline by construction |
| B. Streaming export: each layer keeps its last frames as explicit state, nothing recomputed | ~1.5 % | a second ONNX export with state in/out |
| C. Slimmer first layers (pool bands sooner) | about half of A or B | retraining |
| D. Inference in a worker (onnxruntime's proxy mode) | same | keeps the page smooth |
| E. AudioContext at 44.1 kHz | – | the browser resamples a 48 kHz microphone to what the net was trained on |

Done: **A + E**. B is the next step if slower devices (tablets) need it.

**In the app** (`createOnsetStream`, `startAlong`): the net is now the default for
play-along, loaded (and warmed up: its first run takes over a second) while the microphone
is asked for; `?onsets=flux` or a failed load falls back to the flux detector (the status
then says "(flux)"). Frames go through the stream: every 4 frames one run annotates them,
and they reach the follower in order, so the follower hears a frame 2–5 frames (23–58 ms)
after it was played, and judges an onset 3 frames later. The live stream's outputs equal the
offline run (max difference 1e-6 over So Sick).

**Measured live** (headless Chrome, the real AudioWorklet path, a recording played with
`?listen=`, caret sampled 4× a second for 100 s against the truth):

| Recording | Flux | Net |
|---|---|---|
| So Sick | 89 % within 1 beat | **97 %** |
| Spanish Shadows | 69 % | **88 %** |
| take: Gymnopédie (48 s) | 56 % | **96 %** |
| Tears in Heaven | 74 % | 69 % |

These match the offline runs. Tears in Heaven is the slow start described above (the
extraction puts the opening pickup a bar early): over the first 100 s the net follower is
behind for a while; over the whole recording both are about 85 %.

4.3 ms per run (at most 11 ms), i.e. about 9 % of one core; in a hidden browser pane, which
gets less CPU, 9.5 ms.

**Also fixed: the caret fell behind when the page draws few frames.** It moved at most
0.1 s worth per animation frame, so below 10 frames a second (a hidden pane draws 3.5) it
lagged further and further behind a follower that knew the right place. Now up to 0.5 s per
frame (its speed limit, 3× the tempo, still prevents jumps).
