// pdf.js is used only to rasterize pages; all later processing works on the bitmaps.
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const RENDER_SCALE = 4; // 4 x 72 dpi = 288 dpi bitmaps; fret digits need the detail

const drop = document.getElementById('drop');
const fileInput = document.getElementById('file');
const pagesEl = document.getElementById('pages');
const loader = document.getElementById('loader');
const filenameEl = document.getElementById('filename');

fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) loadPdf(fileInput.files[0]);
});

// Accept drops anywhere in the window, so a near miss doesn't make the browser open the PDF itself.
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) drop.classList.remove('over');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const file = e.dataTransfer.files[0];
  if (file) loadPdf(file);
});

async function loadPdf(file) {
  await digitNetReady;
  await rhythmNetReady;
  player?.stop();
  pagesEl.textContent = '';
  let pdf;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    pdf = await pdfjsLib.getDocument({ data }).promise;
  } catch (err) {
    pagesEl.textContent = `Could not open ${file.name}: ${err.message}`;
    return;
  }
  // Hide the loader once a PDF is open; clicking the header brings it back.
  filenameEl.textContent = file.name;
  loader.open = false;
  const pages = [];
  const pageTexts = []; // text items per page, for capo / tuning marks
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const pageEl = document.createElement('div');
    pageEl.className = 'page';
    pageEl.style.width = viewport.width / RENDER_SCALE + 'px';
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    pageEl.appendChild(canvas);
    pagesEl.appendChild(pageEl);
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    const ink = binarize(ctx.getImageData(0, 0, canvas.width, canvas.height));
    const staffs = detectStaffs(ink);
    const textItems = await pageTextItems(page, viewport);
    pageTexts.push(textItems);
    analyzeStaffs(ink, staffs, textFretsOn || musicGlyphsOn ? textItems : null);
    for (const s of staffs) s.page = pages.length;
    pages.push({ pageEl, w: canvas.width, h: canvas.height, staffs });
  }

  // Timing runs over the whole piece: bars are numbered and ties are followed
  // across rows and pages.
  const tabs = pages.flatMap((p) => p.staffs.filter((s) => s.kind === 'tab'));
  // Capo / tuning: from how tab and notation line up over the whole piece.
  const tuning = applyTuning(tabs, printedTuning(pageTexts));
  if (tuning.match.some((o) => o)) console.log('tuning:', tuning);
  let timing = computeTiming(tabs);
  // Bars the rules couldn't time exactly get their onsets from the rhythm
  // net (asynchronous), then the piece is timed again with them.
  if (rhythmNet) {
    const overrides = await rhythmOnsets(tabs);
    if (overrides.size) timing = computeTiming(tabs, overrides);
  }
  lastScore = { pages, tabs, tuning, ...timing };
  console.log('score:', lastScore);

  let barNo = 0; // bars counted so far, in page order (not playing order)
  for (const p of pages) {
    p.pageEl.appendChild(drawOverlay(p.w, p.h, p.staffs, barNo));
    for (const s of p.staffs) if (s.bars) barNo += s.bars.length;
  }

  // PDF-to-MIDI: offer the result as a download.
  const link = document.getElementById('midi');
  if (link) {
    if (link.href) URL.revokeObjectURL(link.href);
    link.href = URL.createObjectURL(new Blob([writeMidi(lastScore)], { type: 'audio/midi' }));
    link.download = file.name.replace(/\.pdf$/i, '') + '.mid';
    link.hidden = false;
  }
  player?.load(lastScore);
  window.dispatchEvent(new CustomEvent('scoreloaded', { detail: lastScore }));
}

let lastScore = null; // the analysis of the most recently loaded PDF
let lastTake = null; // the raw input of the latest play-along session (diagnostics)

// Diagnostics: download the latest play-along input as a WAV file (console: saveTake()).
function saveTake(name = 'take.wav') {
  if (!lastTake) return console.warn('no play-along take yet');
  const n = lastTake.chunks.reduce((a, c) => a + c.length, 0);
  const buf = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, t) => [...t].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); buf.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true);
  buf.setUint32(24, lastTake.sampleRate, true); buf.setUint32(28, lastTake.sampleRate * 2, true);
  buf.setUint16(32, 2, true); buf.setUint16(34, 16, true); str(36, 'data'); buf.setUint32(40, n * 2, true);
  let o = 44;
  for (const c of lastTake.chunks) for (const v of c) { buf.setInt16(o, Math.max(-1, Math.min(1, v)) * 32767, true); o += 2; }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })), download: name });
  a.click();
  console.log(`saved ${(n / lastTake.sampleRate).toFixed(1)} s as ${name}`);
}

// Bars and fret numbers for every TAB staff; where a notation staff sits right
// above it, also its note heads and the pitch cross-check. Tab-only rows keep
// the pitch from the tab alone (note.check stays undefined).
function analyzeStaffs(ink, staffs, textItems) {
  let notation = null; // the notation staff right above the current TAB, if any
  const glyphs = musicGlyphsOn && textItems ? musicGlyphs(textItems) : [];
  for (const s of staffs) {
    if (s.kind === 'notation') {
      notation = s;
      continue;
    }
    Object.assign(s, detectBars(ink, s));
    Object.assign(s, detectFrets(ink, s));
    if (textItems && textFretsOn) useTextFrets(ink, s, textItems);
    // A short last "bar" without any fret numbers only holds a courtesy time
    // signature printed after the row's final bar line.
    const last = s.bars[s.bars.length - 1];
    if (s.bars.length > 1 && last.x1 - last.x0 < 4 * s.spacing && !s.notes.some((n) => n.x > last.x0 && n.x < last.x1)) s.bars.pop();
    mergeSlivers(s);
    for (const n of s.notes) n.midi = OPEN_STRINGS[n.string - 1] + n.fret;
    if (notation && s.lines[0] - notation.lines[4] < 12 * s.spacing) {
      s.notation = notation;
      Object.assign(notation, detectHeads(ink, notation, s.lines[0] - s.spacing));
      // Heads, dots, flags and rests from a music font, where the PDF has one.
      if (glyphs.length) useMusicGlyphs(notation, glyphs, s.lines[0] - s.spacing);
      checkPitches(s, notation.heads);
      for (const h of notation.heads) readNoteShape(ink, notation, h);
      if (notation.fromGlyphs) glyphValues(notation);
      notation.tupletMarks = textItems ? tupletMarks(textItems, glyphs, notation, s) : [];
      notation.timeSig = detectTimeSignature(ink, notation);
    }
    notation = null;
  }
}

// Binarize: 1 = ink, 0 = paper. The cut-off is light on purpose: a thin line
// that falls between two pixel rows renders as two mid-grey rows.
function binarize(img) {
  const { width: w, height: h, data } = img;
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const lum = (data[4 * i] * 299 + data[4 * i + 1] * 587 + data[4 * i + 2] * 114) / 1000;
    dark[i] = data[4 * i + 3] >= 128 && lum < 200 ? 1 : 0;
  }
  return { w, h, dark };
}

// ---------------------------------------------------------------------------
// Staff detection
//
// Staff lines are the only marks that run across most of the page width, so
// counting dark pixels per pixel row gives a sharp peak for every staff line.
// Peaks that repeat at an even spacing form a staff: 6 lines = TAB, 5 = notation.
// Returns [{ kind: 'tab' | 'notation', lines: [y, ...], spacing, x0, x1 }].

function detectStaffs({ w, h, dark }) {
  // 1. Dark pixels per row.
  const rowCount = new Uint32Array(h);
  for (let y = 0; y < h; y++) {
    let c = 0;
    for (let x = 0, i = y * w; x < w; x++, i++) c += dark[i];
    rowCount[y] = c;
  }

  // 2. A line row stands out sharply from the rows a few pixels above and
  //    below it (text and notes don't). Merge touching rows (a line can be
  //    2-3 px thick) into one line at their center. Requiring only 15% of the
  //    page width keeps short rows of music (e.g. a half-width last row).
  const R = 2 * RENDER_SCALE;
  const minLength = 0.15 * w;
  const isLine = (y) =>
    y >= R && y < h - R && rowCount[y] - Math.max(rowCount[y - R], rowCount[y + R]) >= minLength;
  // A staff line is (nearly) continuous between its ends; a row of short
  // ledger lines under bass notes is not, even if it adds up to a lot of ink.
  const fill = (y) => {
    let first = 0, last = w - 1;
    while (first < w && !dark[y * w + first]) first++;
    while (last > first && !dark[y * w + last]) last--;
    return rowCount[y] / (last - first + 1);
  };
  const lines = [];
  for (let y = 0; y < h; y++) {
    if (!isLine(y)) continue;
    const start = y;
    let best = y;
    while (y + 1 < h && isLine(y + 1)) if (rowCount[++y] > rowCount[best]) best = y;
    if (fill(best) >= 0.6) lines.push((start + y) / 2);
  }

  // 3. Group lines that follow each other at an even spacing.
  const maxGap = 0.02 * h; // well above line spacing, below the gap between staffs
  const groups = [];
  let group = lines.length ? [lines[0]] : [];
  for (let i = 1; i < lines.length; i++) {
    const gap = lines[i] - group[group.length - 1];
    const mean = group.length > 1 ? (group[group.length - 1] - group[0]) / (group.length - 1) : gap;
    if (gap < maxGap && Math.abs(gap - mean) <= 0.25 * mean) {
      group.push(lines[i]);
    } else {
      groups.push(group);
      group = [lines[i]];
    }
  }
  if (group.length) groups.push(group);

  // 4. Keep 5- and 6-line groups and find how far each staff runs horizontally:
  //    a column belongs to the staff if at least half its lines are dark there.
  return groups
    .filter((g) => g.length === 5 || g.length === 6)
    .map((g) => {
      const rows = g.map(Math.round);
      let x0 = -1, x1 = -1;
      for (let x = 0; x < w; x++) {
        let hits = 0;
        for (const y of rows) {
          if (dark[(y - 1) * w + x] || dark[y * w + x] || dark[(y + 1) * w + x]) hits++;
        }
        if (hits * 2 >= rows.length) {
          if (x0 < 0) x0 = x;
          x1 = x;
        }
      }
      return {
        kind: g.length === 6 ? 'tab' : 'notation',
        lines: g,
        spacing: (g[g.length - 1] - g[0]) / (g.length - 1),
        x0,
        x1,
      };
    });
}

// ---------------------------------------------------------------------------
// Bar line detection
//
// Inside a TAB staff, a bar line is the only mark that is inked over the full
// height from the top to the bottom string; fret numbers and the "TAB" clef
// are much shorter. Touching ink columns form one line; lines closer than half
// a string spacing form a double bar line (section end, repeat).
// Returns { barlines: [{ x0, x1, double }], bars: [{ x0, x1 }] }.

function detectBars({ w, dark }, staff) {
  const sp = staff.spacing;
  const top = Math.round(staff.lines[0]);
  const bottom = Math.round(staff.lines[staff.lines.length - 1]);
  const need = 0.9 * (bottom - top + 1);
  // Some tabs (e.g. TablEdit) hang a rhythm stem below every fret number. A
  // stem from a note on the top string spans ~90% of the staff too, but it
  // starts below that number and runs on far below the bottom string; a bar
  // line starts at the top string and ends at the bottom one.
  const inked = (x, y0, y1) => {
    let c = 0;
    for (let y = Math.round(y0); y <= Math.round(y1); y++) c += dark[y * w + x];
    return c / (Math.round(y1) - Math.round(y0) + 1);
  };

  // 1. Columns inked over (nearly) the full staff height; merge touching columns.
  const runs = [];
  for (let x = staff.x0; x <= staff.x1; x++) {
    let c = 0;
    for (let y = top; y <= bottom; y++) c += dark[y * w + x];
    if (c < need) continue;
    if (inked(x, top, top + 0.3 * sp) < 0.8 || inked(x, bottom + 0.3 * sp, bottom + 0.8 * sp) > 0.8) continue;
    const last = runs[runs.length - 1];
    if (last && last.x1 === x - 1) last.x1 = x;
    else runs.push({ x0: x, x1: x });
  }

  // 1b. A strum or arpeggio arrow drawn through all strings is no bar line:
  //     at an end (between the outer two strings or beyond them) it widens
  //     into an arrowhead that tapers to the tip where it stops, while a bar line keeps its width up
  //     to the outer string and stops there or runs on (a line joining the
  //     notation staff, which a tie may cross). Rows on a string line don't count
  //     (the line is far wider than any arrowhead), and only ink connected to
  //     the stroke on both sides does, so neither a bar number above the line
  //     nor a fret number touching it does. Arrows are
  //     kept as `strokes` (their columns hold no fret digits either).
  const strokes = [];
  // Ink connected to the stroke in row y: [left, right] of it beyond the
  // stroke's columns, or null where the stroke has ended.
  const sidesAt = (y, r) => {
    let a = r.x0, b = r.x1;
    if (![...Array(r.x1 - r.x0 + 1).keys()].some((k) => dark[y * w + r.x0 + k])) return null;
    while (a > 0 && dark[y * w + a - 1]) a--;
    while (b < w - 1 && dark[y * w + b + 1]) b++;
    return [r.x0 - a, b - r.x1];
  };
  const h = dark.length / w;
  const widens = (r, y0, dir) => {
    const lw = r.x1 - r.x0 + 1;
    let widened = -1; // last row (steps from y0) where the stroke was wider
    let widest = 0, lastW = 0; // widest head row, and the last row before the end
    for (let k = 0; k < 3 * sp; k++) {
      const y = Math.round(y0 + dir * k);
      if (y < 0 || y >= h) return false;
      const sides = sidesAt(y, r);
      // The stroke ends: an arrow if it had a head that tapers to a tip (fret
      // numbers touching a bar line on both sides end as wide as they are).
      if (!sides) return widened >= 0 && lastW <= 0.6 * widest;
      const [l, rr] = sides, wy = l + lw + rr;
      if (wy < 1.2 * sp) lastW = wy; // (rows on a string line don't count)
      // A head widens to both sides (a fret number touching the line, to one).
      const head = wy > Math.max(2.5 * lw, 0.2 * sp) && wy < 1.2 * sp && Math.min(l, rr) >= Math.max(1, 0.06 * sp, 0.3 * Math.max(l, rr));
      if (head) {
        widened = k;
        widest = Math.max(widest, wy);
      }
      else if (widened >= 0 && wy < 1.2 * sp && k - widened > 0.6 * sp) return false; // runs on: a line a tie crossed
    }
    return false; // runs on: a line joining another staff
  };
  const lines = runs.filter((r) => {
    const arrow = widens(r, top + 0.6 * sp, -1) || widens(r, bottom - 0.6 * sp, 1);
    if (arrow) strokes.push(r);
    return !arrow;
  });

  // 2. Merge runs that sit close together into one (double) bar line.
  const barlines = [];
  for (const r of lines) {
    const last = barlines[barlines.length - 1];
    if (last && r.x0 - last.x1 < staff.spacing / 2) {
      last.x1 = r.x1;
      last.double = true;
    } else {
      barlines.push({ x0: r.x0, x1: r.x1, double: false });
    }
  }

  // 3. The bracket joining notation and TAB merges with the opening line of a
  //    row; that is not a double bar line. A row of music may also not draw a
  //    line at its start or end; use the staff edges there instead.
  if (barlines.length && barlines[0].x0 === staff.x0) barlines[0].double = false;
  if (!barlines.length || barlines[0].x0 - staff.x0 > staff.spacing) {
    barlines.unshift({ x0: staff.x0, x1: staff.x0, double: false });
  }
  if (staff.x1 - barlines[barlines.length - 1].x1 > staff.spacing) {
    barlines.push({ x0: staff.x1, x1: staff.x1, double: false });
  }

  // 4. Repeat signs: a double bar line with two dots beside it, one above the
  //    other near the middle of the staff. Dots on the right start a repeat,
  //    on the left end one. Engravers centre the pair either on the staff's
  //    middle or on the string nearest to it (e.g. the 3rd), so the pair's
  //    centre may be up to half a string spacing off the middle. Dots may sit
  //    on a string line, so on line rows a pixel counts only where ink
  //    continues above and below the line.
  const onLine = (y) => staff.lines.some((l) => Math.abs(y - l) <= 2);
  const inkAt = (x, y) => {
    if (!onLine(y)) return dark[y * w + x];
    let ya = y, yb = y;
    while (onLine(ya)) ya--;
    while (onLine(yb)) yb++;
    return dark[ya * w + x] && dark[yb * w + x];
  };
  const mid = (staff.lines[0] + staff.lines[staff.lines.length - 1]) / 2;
  const dotsBeside = (xa, xb) => {
    const dots = findBlobs(inkAt, Math.round(xa), Math.round(staff.lines[1]), Math.round(xb), Math.round(staff.lines[4])).filter(
      (b) => b.w >= 0.15 * sp && b.w <= 0.5 * sp && b.h >= 0.15 * sp && b.h <= 0.5 * sp && b.fill >= 0.6,
    );
    return dots.some((a) =>
      dots.some((c) => c.y > a.y + 0.7 * sp && c.y < a.y + 2.3 * sp && Math.abs(c.x - a.x) <= 0.2 * sp && Math.abs((a.y + c.y) / 2 - mid) <= 0.6 * sp),
    );
  };
  for (const b of barlines) {
    b.repeatStart = b.double && dotsBeside(b.x1 + 2, b.x1 + 0.8 * sp);
    b.repeatEnd = b.double && dotsBeside(b.x0 - 0.8 * sp, b.x0 - 2);
  }

  // 5. Bars are the spaces between consecutive bar lines. A very short first
  //    "bar" is the row's label area (string names before a repeat sign).
  const bars = [];
  for (let i = 1; i < barlines.length; i++) {
    bars.push({
      x0: barlines[i - 1].x1,
      x1: barlines[i].x0,
      repeatStart: barlines[i - 1].repeatStart,
      repeatEnd: barlines[i].repeatEnd,
    });
  }
  if (bars.length > 1 && bars[0].x1 - bars[0].x0 < 5 * sp) bars.shift();
  return { barlines, bars, strokes };
}

// An empty "bar" narrower than 3 string spacings is no bar: something read as
// a bar line next to a real one (an arrow, a bracket). It joins its
// neighbour (the next bar; the previous one if it ends a repeat), so it adds
// no beats nobody plays.
function mergeSlivers(staff) {
  const bars = staff.bars;
  const empty = (b) => !staff.notes.some((n) => n.x > b.x0 && n.x < b.x1);
  // The row's label area (clef, string names) read as a first bar, because a
  // line (an arpeggio, say) follows it: empty and much narrower than the
  // row's other bars. (detectBars drops it when it is very short.)
  if (bars.length > 2 && empty(bars[0])) {
    const widths = bars.slice(1).map((b) => b.x1 - b.x0).sort((a, b) => a - b);
    if (bars[0].x1 - bars[0].x0 < 0.5 * widths[widths.length >> 1]) {
      bars[1].repeatStart ||= bars[0].repeatStart;
      (staff.slivers ||= []).push(bars.shift());
    }
  }
  for (let i = 0; i < bars.length && bars.length > 1; i++) {
    const b = bars[i];
    if (b.x1 - b.x0 >= 3 * staff.spacing || !empty(b)) continue;
    if (i + 1 < bars.length && !(b.repeatEnd && i > 0)) {
      bars[i + 1].x0 = b.x0;
      bars[i + 1].repeatStart ||= b.repeatStart;
    } else {
      bars[i - 1].x1 = b.x1;
      bars[i - 1].repeatEnd ||= b.repeatEnd;
    }
    (staff.slivers ||= []).push(b);
    bars.splice(i--, 1);
  }
}

// Connected ink blobs inside a rectangle (4-connected), where inkAt(x, y)
// says what counts as ink. Returns [{ x, y, w, h, fill }] (center, size in
// px, share of the bounding box that is ink).
function findBlobs(inkAt, x0, y0, x1, y1) {
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  if (W <= 0 || H <= 0) return [];
  const at = (x, y) => inkAt(x + x0, y + y0);
  const seen = new Uint8Array(W * H);
  const out = [];
  for (let i = 0; i < W * H; i++) {
    const sx = i % W, sy = (i / W) | 0;
    if (seen[i] || !at(sx, sy)) continue;
    let n = 0, bx0 = W, by0 = H, bx1 = -1, by1 = -1;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % W, y = (j / W) | 0;
      n++;
      bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x);
      by0 = Math.min(by0, y); by1 = Math.max(by1, y);
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const k = ny * W + nx;
        if (!seen[k] && at(nx, ny)) {
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
    out.push({ x: x0 + (bx0 + bx1) / 2, y: y0 + (by0 + by1) / 2, w: bw, h: bh, fill: n / (bw * bh) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fret number detection
//
// Fret numbers sit centered on their string line, which usually runs straight
// through them. Per string we look at a band of one string spacing around the
// line, ignoring the line's own pixel rows:
//   1. Runs of inked columns in the band are glyph candidates; a run needs at
//      least one column with a few ink pixels (thin tie arcs don't count).
//   2. Glyphs that continue above or below the band (the "TAB" clef letters)
//      or are wider than a string spacing (tie arcs) are dropped.
//   3. Each glyph is scaled to a small grid and compared with digits drawn in
//      standard fonts at the same pixel height. On the line's own rows a pixel
//      counts as ink only where the digit continues above and below the line.
//   4. Digits right next to each other on one string form one number ("12").
// Pages are rendered at 288 dpi for this: at 144 dpi a digit is ~7x10 px and
// 0 / 8 / 9 come down to single pixels.
// Returns { notes: [{ string: 1..6 (1 = top line = high e), x, fret, score, box }],
//           rejected: [{ string, box, reason }] } (the latter for debugging).

const GRID_W = 8, GRID_H = 12;
const MAX_SCORE = 0.3; // worse matches are not taken for digits

function detectFrets({ w, dark }, staff) {
  const sp = staff.spacing;
  const width = staff.x1 - staff.x0 + 1;

  // Pixel rows that belong to a string line (most of the row inked).
  const lineRow = new Set();
  for (const L of staff.lines) {
    for (let y = Math.floor(L) - 1; y <= Math.ceil(L) + 1; y++) {
      let c = 0;
      for (let x = staff.x0; x <= staff.x1; x++) c += dark[y * w + x];
      if (c >= 0.5 * width) lineRow.add(y);
    }
  }
  // Columns covered by bar lines.
  const barCol = new Set();
  for (const b of [...staff.barlines, ...staff.strokes]) for (let x = b.x0 - 1; x <= b.x1 + 1; x++) barCol.add(x);

  // Rhythm stems (TablEdit and similar hang one below every fret number):
  // vertical ink runs longer than a string spacing with nothing beside them.
  // They are not part of any digit.
  const SY0 = Math.max(0, Math.round(staff.lines[0] - sp));
  const SY1 = Math.round(staff.lines[5] + 4 * sp);
  const SH = SY1 - SY0 + 1;
  const stem = new Uint8Array(width * SH);
  const side = Math.max(3, Math.round(0.08 * sp));
  for (let x = staff.x0 + side; x <= staff.x1 - side; x++) {
    for (let y = SY0; y <= SY1; y++) {
      if (!dark[y * w + x]) continue;
      const start = y;
      while (y + 1 <= SY1 && dark[(y + 1) * w + x]) y++;
      if (y - start + 1 < sp) continue;
      let beside = 0, rows = 0;
      for (let yy = start; yy <= y; yy++) {
        if (lineRow.has(yy)) continue;
        rows++;
        if (dark[yy * w + x - side] || dark[yy * w + x + side]) beside++;
      }
      if (beside <= 0.3 * rows) for (let yy = start; yy <= y; yy++) stem[(yy - SY0) * width + x - staff.x0] = 1;
    }
  }
  const isStem = (x, y) => y >= SY0 && y <= SY1 && stem[(y - SY0) * width + x - staff.x0] === 1;
  const ink0 = (x, y) => dark[y * w + x] && !isStem(x, y);

  // Only look inside the bars (not at a label area before the first bar).
  const X0 = staff.bars.length ? staff.bars[0].x0 : staff.x0;
  const X1 = staff.bars.length ? staff.bars[staff.bars.length - 1].x1 : staff.x1;

  const minInk = Math.max(2, Math.round(0.2 * sp));
  const notes = [];
  const rejected = []; // candidates that were not taken, for debugging
  staff.lines.forEach((L, i) => {
    const yTop = Math.round(L - sp / 2), yBot = Math.round(L + sp / 2);
    const ink = (x, y) => !lineRow.has(y) && ink0(x, y);
    // Ink of the digit itself: on a line row, a pixel counts only if the digit
    // continues right above and below the line (the sides of a 0, the waist of
    // an 8), so the line itself disappears.
    const digitInk = (x, y) => {
      if (!lineRow.has(y)) return ink0(x, y);
      let ya = y, yb = y;
      while (lineRow.has(ya)) ya--;
      while (lineRow.has(yb)) yb++;
      return ink0(x, ya) && ink0(x, yb);
    };

    // 1.-2. Runs of inked columns; a run is a digit candidate if at least one
    //      column has real ink (thin parts like the flag of a 1 stay attached).
    const runs = [];
    for (let x = X0; x <= X1; x++) {
      let c = 0;
      if (!barCol.has(x)) for (let y = yTop; y <= yBot; y++) c += ink(x, y);
      if (c === 0) continue;
      const last = runs[runs.length - 1];
      if (last && last.x1 === x - 1) {
        last.x1 = x;
        last.peak = Math.max(last.peak, c);
      } else {
        runs.push({ x0: x, x1: x, peak: c });
      }
    }

    const digits = [];
    for (const r of runs) {
      if (r.peak < minInk) continue;
      let top = Infinity, bottom = -Infinity, outside = false;
      for (let x = r.x0; x <= r.x1; x++) {
        for (let y = yTop; y <= yBot; y++) {
          if (ink(x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
        }
        if (ink(x, yTop - 1) || ink(x, yBot + 1)) outside = true;
      }
      let h = bottom - top + 1, wd = r.x1 - r.x0 + 1;
      let box = { x0: r.x0, y0: top, w: wd, h };
      // Some engravers (e.g. Guitar Pro exports) draw fret numbers a little
      // above or below the middle of the line, so the glyph spills out of the
      // band. Then look at it as connected ink between the neighbouring
      // lines: the blobs that cross this line are the glyph; blobs that don't
      // (the edge of a digit on the next string) are someone else's. It is a
      // digit if it still sits around the line and is no taller than a string
      // spacing; the TAB clef and other tall marks stay rejected.
      if (outside) {
        const glyph = glyphAroundLine(digitInk, lineRow, staff, i, r.x0, r.x1);
        if (glyph) {
          ({ x0: box.x0, y0: box.y0, w: box.w, h: box.h } = glyph);
          h = box.h;
          wd = box.w;
          outside = false;
        }
      }
      // The net also reads the small digits of grace notes, so it gets lower glyphs.
      const minH = (digitNet || digitSamples ? 0.3 : 0.5) * sp;
      const reason = outside ? 'taller than a digit' : h < minH ? 'too low' : wd > sp ? 'too wide' : null;
      if (reason) {
        rejected.push({ string: i + 1, box, reason });
        continue;
      }

      // 3. Recognize.
      if (digitSamples) digitSamples.push({ staff, string: i + 1, box, ink: digitInk });
      const best = digitNet ? netDigit(digitInput(digitInk, box, sp)) : matchDigit(sampleGrid(digitInk, box), wd / h, h);
      if (best.score <= MAX_SCORE) digits.push({ ...box, digit: best.digit, score: best.score, alts: best.alts });
      else rejected.push({ string: i + 1, box, reason: `no digit (best ${best.digit}, ${best.score.toFixed(2)})` });
    }

    // 4. Join neighbouring digits into one fret number.
    for (let k = 0; k < digits.length; k++) {
      const d = digits[k];
      const next = digits[k + 1];
      if (next && next.x0 - (d.x0 + d.w) <= 0.3 * sp && d.digit >= 1 && d.digit <= 2) {
        notes.push({
          string: i + 1,
          x: (d.x0 + next.x0 + next.w) / 2,
          fret: d.digit * 10 + next.digit,
          score: Math.max(d.score, next.score),
          box: { x0: d.x0, y0: Math.min(d.y0, next.y0), x1: next.x0 + next.w, y1: Math.max(d.y0 + d.h, next.y0 + next.h) },
        });
        k++;
      } else {
        notes.push({
          string: i + 1,
          x: d.x0 + d.w / 2,
          fret: d.digit,
          score: d.score,
          alts: d.alts,
          box: { x0: d.x0, y0: d.y0, x1: d.x0 + d.w, y1: d.y0 + d.h },
        });
      }
    }
  });
  notes.sort((a, b) => a.x - b.x || a.string - b.string);
  return { notes, rejected };
}

// ---------------------------------------------------------------------------
// Fret numbers from the PDF's text
//
// Most tab PDFs that come from notation software (TablEdit, Guitar Pro,
// MuseScore, LilyPond, PowerTab, ...) keep every fret number as a text item,
// so pdf.js gives its value and position exactly; reading pixels is only
// needed for scans and for PDFs that turned their text into outlines. A
// staff takes its fret numbers from the text when
//   - the text items sit on its strings: all digits, digit height between
//     0.25 and 1.1 string spacings (not a time signature), centred within 0.4
//     spacings of a line, inside the bars;
//   - ink is drawn where the text is (an OCR layer on a scan is invisible);
//   - there are enough of them (at least 3, and half as many as the glyph
//     reader found);
//   - where both readings have a number at the same place, they mostly agree
//     (fonts with their own character codes, e.g. Guitar Pro 5's, give
//     wrong digits).
// ?text=off in the URL turns this off (to compare).

const textFretsOn = new URLSearchParams(location.search).get('text') !== 'off';
const DIGIT_EM = 0.72; // digit height / font size, about the same in common fonts

// Upright text items of a page in canvas pixels: { str, x0, x1, base, size }.
async function pageTextItems(page, viewport) {
  const out = [];
  try {
    const tc = await page.getTextContent();
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = pdfjsLib.Util.transform(viewport.transform, it.transform);
      const size = Math.hypot(t[2], t[3]);
      if (!(size > 0) || Math.abs(t[1]) > 0.01 * size || Math.abs(t[2]) > 0.01 * size || t[0] <= 0) continue;
      out.push({ str: it.str, x0: t[4], x1: t[4] + it.width * viewport.scale, base: t[5], size });
    }
  } catch (e) {
    console.warn('no text layer:', e);
  }
  return out;
}

function useTextFrets({ w, h, dark }, staff, items) {
  const sp = staff.spacing;
  const X0 = staff.bars.length ? staff.bars[0].x0 : staff.x0;
  const X1 = staff.bars.length ? staff.bars[staff.bars.length - 1].x1 : staff.x1;
  const nearLine = (y) => staff.lines.some((L) => Math.abs(y - L) <= Math.max(2, 0.1 * sp));
  const found = [];
  for (const it of items) {
    // Digits, with the decorations tab programs put around them: brackets for
    // ghost and tied notes, <> for harmonics, a dot after the number (TablEdit).
    if (!/^[\s()<>\[\].*\d]+$/.test(it.str) || !/\d/.test(it.str)) continue;
    const digitH = DIGIT_EM * it.size;
    if (digitH < 0.25 * sp || digitH > 1.1 * sp) continue;
    const cy = it.base - digitH / 2;
    let string = 0, best = Infinity;
    staff.lines.forEach((L, k) => {
      if (Math.abs(cy - L) < best) { best = Math.abs(cy - L); string = k + 1; }
    });
    if (best > 0.4 * sp) continue;
    const len = it.str.length, cw = (it.x1 - it.x0) / len;
    for (const m of it.str.matchAll(/\d{1,2}/g)) {
      const x0 = it.x0 + m.index * cw, x1 = x0 + m[0].length * cw;
      if (x1 < X0 || x0 > X1) continue;
      // Ink where the number is (rows on a string line don't count).
      let inked = 0;
      for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(w - 1, Math.ceil(x1)); x++) {
        for (let y = Math.max(0, Math.round(cy - digitH / 2)); y <= Math.min(h - 1, Math.round(cy + digitH / 2)); y++) {
          if (!nearLine(y) && dark[y * w + x]) { inked++; break; }
        }
      }
      if (inked < 2) continue;
      found.push({
        string,
        x: (x0 + x1) / 2,
        fret: Number(m[0]),
        score: 0,
        alts: [],
        text: true,
        box: { x0, y0: cy - digitH / 2, x1, y1: cy + digitH / 2 },
      });
    }
  }
  if (found.length < 3 || found.length < 0.5 * staff.notes.length) return;
  // Agreement with the glyph reader where both have a number.
  let both = 0, same = 0;
  for (const t of found) {
    const g = staff.notes.find((n) => n.string === t.string && Math.abs(n.x - t.x) < 0.5 * sp);
    if (!g) continue;
    both++;
    if (g.fret === t.fret) same++;
  }
  if (both >= 5 && same < 0.7 * both) return;
  found.sort((a, b) => a.x - b.x || a.string - b.string);
  staff.textFrets = { found: found.length, glyphs: staff.notes.length, both, same };
  staff.notes = found;
}

// ---------------------------------------------------------------------------
// Notation symbols from the PDF's music font
//
// Newer notation programs (MuseScore, Guitar Pro 6+, Dorico, ...) draw note
// heads, dots, flags and rests as characters of a SMuFL music font (Bravura,
// Leland, MScore, GP's Bravura, ...), with standard code points. Where a
// notation staff has such heads, they replace the pixel heads: their kind
// (whole / half / black) is exact, grace notes are told apart by size, and
// rests become events, so bars with rests can add up. Stems and beams are
// still read from pixels. ?glyphs=off turns this off.
//
// SMuFL places a glyph's origin on its staff position: note heads, dots and
// rests are vertically centred on the text baseline (rests roughly), flags
// hang from the stem end. One em is four staff spaces.

const musicGlyphsOn = new URLSearchParams(location.search).get('glyphs') !== 'off';
const SMUFL_HEADS = { 0xe0a0: 8, 0xe0a2: 4, 0xe0a3: 2, 0xe0a4: 1, 0xe0a9: 1 }; // double whole, whole, half, black, x
const SMUFL_RESTS = { 0xe4e2: 8, 0xe4e3: 'bar', 0xe4e4: 2, 0xe4e5: 1, 0xe4e6: 0.5, 0xe4e7: 0.25, 0xe4e8: 0.125, 0xe4e9: 0.0625, 0xe4f4: 'bar', 0xe4f5: 2 };
const SMUFL_DOT = 0xe1e7;
const isFlag = (c) => c >= 0xe240 && c <= 0xe247; // 8th up/down, 16th, 32nd, 64th

// Every private-use character of the page's text, one by one.
function musicGlyphs(items) {
  const out = [];
  for (const it of items) {
    const chars = [...it.str];
    const cw = (it.x1 - it.x0) / chars.length;
    chars.forEach((ch, k) => {
      const code = ch.codePointAt(0);
      if (code >= 0xe000 && code <= 0xf8ff) out.push({ code, x0: it.x0 + k * cw, w: cw, y: it.base, size: it.size });
    });
  }
  return out;
}

function useMusicGlyphs(staff, glyphs, yMax) {
  const sp = staff.spacing, em = 4 * sp;
  const mine = glyphs.filter(
    (g) => g.x0 >= staff.x0 - sp && g.x0 <= staff.x1 && g.y >= staff.lines[0] - 6 * sp && g.y <= Math.min(yMax, staff.lines[4] + 6 * sp) && g.size > 0.4 * em && g.size < 1.6 * em,
  );
  const headGlyphs = mine.filter((g) => SMUFL_HEADS[g.code]);
  if (headGlyphs.length < 3) return;
  const sizes = headGlyphs.map((g) => g.size).sort((a, b) => a - b);
  const normal = sizes[sizes.length >> 1];
  const width = (g) => (g.w > 0.6 * sp && g.w < 2 * sp ? g.w : 1.18 * sp);
  staff.heads = headGlyphs
    .filter((g) => g.size >= 0.8 * normal) // smaller heads are grace notes: no time of their own
    .map((g) => ({
      x: g.x0 + width(g) / 2,
      y: g.y,
      pos: Math.round((staff.lines[4] - g.y) / (sp / 2)),
      hollow: SMUFL_HEADS[g.code] > 1,
      glyphBeats: SMUFL_HEADS[g.code],
      x0: g.x0,
      y0: g.y - sp / 2,
      x1: g.x0 + width(g),
      y1: g.y + sp / 2,
    }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  staff.dots = mine.filter((g) => g.code === SMUFL_DOT).map((g) => ({ x: g.x0 + Math.min(g.w, 0.4 * sp) / 2, y: g.y }));
  staff.flags = mine.filter((g) => isFlag(g.code)).map((g) => ({ x: g.x0, y: g.y, beams: 1 + ((g.code - 0xe240) >> 1) }));
  staff.rests = mine
    .filter((g) => SMUFL_RESTS[g.code] !== undefined && g.size >= 0.8 * normal)
    .map((g) => {
      const v = SMUFL_RESTS[g.code];
      const x = g.x0 + width(g) / 2;
      const dotted = staff.dots.some((d) => d.x > x && d.x < x + 1.5 * sp && Math.abs(d.y - g.y) <= sp);
      return { x, y: g.y, value: v === 'bar' ? 4 : v * (dotted ? 1.5 : 1), wholeBar: v === 'bar' };
    });
  staff.fromGlyphs = true;
}

// Values of glyph heads, after readNoteShape found stems, beams and dots:
// whole and half notes from the head itself, a flag glyph at the stem end
// overrides the counted beams.
function glyphValues(staff) {
  const sp = staff.spacing;
  for (const h of staff.heads) {
    if (!h.glyphBeats) continue;
    const dot = h.dotted ? 1.5 : 1;
    if (h.glyphBeats > 1) {
      h.value = h.glyphBeats * dot;
      continue;
    }
    if (h.stem) {
      const flag = staff.flags.find(
        (f) => Math.abs(f.x - h.stemX) <= 0.5 * sp && (h.stem === 'up' ? f.y < h.y && f.y > h.y - 6 * sp : f.y > h.y && f.y < h.y + 6 * sp),
      );
      if (flag) h.beams = flag.beams;
    }
    h.value = (1 / 2 ** h.beams) * dot;
  }
}

// The glyph on string i (0-based) within the columns x0..x1, for a run whose
// ink spills out of the band around the line: connected blobs of digit ink
// (4-connected) between the neighbouring lines, keeping the blobs that cross
// this line. Returns its box, or null if it doesn't look like one fret
// number: reaching the neighbouring lines, taller than a string spacing, or
// centred too far from the line.
function glyphAroundLine(digitInk, lineRow, staff, i, x0, x1) {
  const sp = staff.spacing, L = staff.lines[i];
  // Rows strictly between the neighbouring lines (outer strings: one spacing out).
  const lim = (y, dir) => {
    while (lineRow.has(y)) y += dir;
    return y;
  };
  const yA = i > 0 ? lim(Math.round(staff.lines[i - 1]), 1) : Math.round(L - sp);
  const yB = i < 5 ? lim(Math.round(staff.lines[i + 1]), -1) : Math.round(L + sp);
  // This line's own rows: digit ink there means the blob crosses the line.
  const own = (y) => lineRow.has(y) && Math.abs(y - L) < sp / 2;
  const at = (x, y) => (lineRow.has(y) && !own(y) ? false : digitInk(x, y));
  const W = x1 - x0 + 1, H = yB - yA + 1;
  if (W <= 0 || H <= 0) return null;
  const seen = new Uint8Array(W * H);
  let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity, found = false;
  for (let s = 0; s < W * H; s++) {
    const sx = s % W, sy = (s / W) | 0;
    if (seen[s] || !at(sx + x0, sy + yA)) continue;
    let bx0 = sx, bx1 = sx, by0 = sy, by1 = sy, crosses = false;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % W, y = (j / W) | 0;
      bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x);
      by0 = Math.min(by0, y); by1 = Math.max(by1, y);
      if (own(y + yA) || (y + yA < L && y + yA + 1 > L)) crosses = true;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const k = ny * W + nx;
        if (!seen[k] && at(nx + x0, ny + yA)) {
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    // A blob that doesn't touch this line's rows still crosses it if it
    // spans the line's position (a whited-out line under the digit).
    if (!crosses && by0 + yA < L && by1 + yA > L) crosses = true;
    if (!crosses) continue;
    found = true;
    gx0 = Math.min(gx0, bx0 + x0); gx1 = Math.max(gx1, bx1 + x0);
    gy0 = Math.min(gy0, by0 + yA); gy1 = Math.max(gy1, by1 + yA);
  }
  if (!found) return null;
  const h = gy1 - gy0 + 1;
  if (gy0 <= yA || gy1 >= yB) return null; // runs into a neighbouring line
  if (h > 0.95 * sp) return null;
  if (Math.abs((gy0 + gy1) / 2 - L) > 0.3 * sp) return null;
  return { x0: gx0, y0: gy0, w: gx1 - gx0 + 1, h };
}

// Scale the box to a gw x gh grid of ink coverage (0..1), sampling 3x3
// points per cell.
function sampleGrid(isInk, box, gw = GRID_W, gh = GRID_H) {
  const g = new Float32Array(gw * gh);
  for (let r = 0; r < gh; r++) {
    for (let c = 0; c < gw; c++) {
      let n = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const x = Math.floor(box.x0 + ((c + (sx + 0.5) / 3) / gw) * box.w);
          const y = Math.floor(box.y0 + ((r + (sy + 0.5) / 3) / gh) * box.h);
          n += isInk(x, y) ? 1 : 0;
        }
      }
      g[r * gw + c] = n / 9;
    }
  }
  return g;
}

// ---------------------------------------------------------------------------
// Digit net: a small CNN that reads one glyph candidate, as an alternative to
// the template matching above. Trained on generated LilyPond pages (see
// ml/README.md); the weights live in ml/model/digit-net.json and are loaded
// at startup. Without that file, or with ?digits=templates in the page URL,
// the templates are used.
//
// Input: the glyph box as a NET_W x NET_H coverage grid (like the templates,
// so it doesn't depend on pixel size) plus its width and height in staff
// spacings and its aspect ratio, which the grid loses. Output: probabilities
// for the digits 0-9 and for "not a digit" (class 10).

const NET_W = 12, NET_H = 16;
let digitNet = null; // { layers } once loaded
let digitSamples = null; // when an array, every recognized candidate is recorded (training data)

const digitNetReady = (async () => {
  const q = new URLSearchParams(location.search);
  if (q.get('digits') === 'templates') return;
  // ?digitnet=NAME loads ml/model/NAME.json instead (to compare experimental nets).
  const name = (q.get('digitnet') || 'digit-net').replace(/[^\w-]/g, '');
  try {
    const url = new URL(`ml/model/${name}.json`, document.currentScript?.src || location.href);
    const r = await fetch(url);
    if (!r.ok) return;
    const json = await r.json();
    const f32 = (b64) => new Float32Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
    digitNet = { layers: json.layers.map((l) => ({ ...l, w: f32(l.w), b: f32(l.b) })) };
    console.log('digit net loaded');
  } catch (e) {
    console.warn('digit net not loaded, using templates:', e);
  }
})();

function digitInput(isInk, box, sp) {
  const grid = sampleGrid(isInk, box, NET_W, NET_H);
  return { grid, extra: Float32Array.of(box.w / sp, box.h / sp, Math.log(box.w / box.h)) };
}

// Forward pass. Layers (as exported from TensorFlow.js, NHWC order):
//   conv: 3x3, same padding, ReLU, then 2x2 max pooling; w [3][3][inC][outC]
//   dense: w [in][out], ReLU except on the last layer (softmax)
// The extra features join after the convolutions are flattened.
function runDigitNet({ grid, extra }) {
  let H = NET_H, W = NET_W, C = 1, x = grid;
  for (const L of digitNet.layers) {
    if (L.type === 'conv') {
      const O = L.out, y = new Float32Array(H * W * O);
      for (let i = 0; i < H; i++) for (let j = 0; j < W; j++) for (let o = 0; o < O; o++) {
        let s = L.b[o];
        for (let di = -1; di <= 1; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= H) continue;
          for (let dj = -1; dj <= 1; dj++) {
            const jj = j + dj;
            if (jj < 0 || jj >= W) continue;
            const xo = (ii * W + jj) * C, wo = ((di + 1) * 3 + dj + 1) * C * O + o;
            for (let c = 0; c < C; c++) s += x[xo + c] * L.w[wo + c * O];
          }
        }
        y[(i * W + j) * O + o] = s > 0 ? s : 0;
      }
      const H2 = H >> 1, W2 = W >> 1, p = new Float32Array(H2 * W2 * O);
      for (let i = 0; i < H2; i++) for (let j = 0; j < W2; j++) for (let o = 0; o < O; o++) {
        const at = (a, b) => y[((2 * i + a) * W + 2 * j + b) * O + o];
        p[(i * W2 + j) * O + o] = Math.max(at(0, 0), at(0, 1), at(1, 0), at(1, 1));
      }
      x = p; H = H2; W = W2; C = O;
    } else {
      if (L.concatExtra) {
        const z = new Float32Array(x.length + extra.length);
        z.set(x);
        z.set(extra, x.length);
        x = z;
      }
      const O = L.out, In = x.length, y = new Float32Array(O);
      for (let o = 0; o < O; o++) {
        let s = L.b[o];
        for (let k = 0; k < In; k++) s += x[k] * L.w[k * O + o];
        y[o] = s;
      }
      if (L.last) {
        const m = Math.max(...y);
        let sum = 0;
        for (let o = 0; o < O; o++) sum += (y[o] = Math.exp(y[o] - m));
        for (let o = 0; o < O; o++) y[o] /= sum;
      } else for (let o = 0; o < O; o++) if (y[o] < 0) y[o] = 0;
      x = y;
    }
  }
  return x;
}

// Same shape of answer as matchDigit: a score where lower is better and
// MAX_SCORE is the cut-off (here: probability 0.5), plus the alternatives.
// "Not a digit" wins by giving the best digit a score above the cut-off.
function netDigit(input) {
  const p = runDigitNet(input);
  const toScore = (q) => ((1 - q) * MAX_SCORE) / 0.5;
  const alts = [...p.slice(0, 10)].map((q, digit) => ({ digit, score: toScore(q) })).sort((a, b) => a.score - b.score);
  return { digit: alts[0].digit, score: alts[0].score, alts, notDigit: p[10] };
}

const digitTemplates = new Map(); // digit height in px -> templates

// Digits 0-9 drawn in a few common fonts and weights, as grids like the ones
// above. They are drawn at the same pixel height as the digit being read, so
// stroke thickness and pixel rounding look alike.
function getDigitTemplates(height) {
  if (digitTemplates.has(height)) return digitTemplates.get(height);
  const templates = [];
  digitTemplates.set(height, templates);
  const size = 4 * height;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  for (const font of ['Arial', 'Helvetica', 'sans-serif', 'Times New Roman', 'serif']) {
    for (const weight of ['normal', 'bold']) for (let d = 0; d <= 9; d++) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#000';
      ctx.font = `${weight} ${height / 0.72}px ${font}`; // digits are ~0.72 em tall
      ctx.textBaseline = 'middle';
      ctx.fillText(String(d), height, size / 2);
      const { dark } = binarize(ctx.getImageData(0, 0, size, size));
      let x0 = size, y0 = size, x1 = -1, y1 = -1;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (!dark[y * size + x]) continue;
          x0 = Math.min(x0, x); x1 = Math.max(x1, x);
          y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
      }
      const box = { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      templates.push({
        digit: d,
        grid: sampleGrid((x, y) => dark[y * size + x], box),
        aspect: box.w / box.h,
      });
    }
  }
  return templates;
}

// Best matching digit: mean grid difference, plus a penalty when the
// width/height ratio differs (keeps "1" apart from the others).
// Also returns `alts`: the best score of every digit, best first, so a later
// step can switch to the runner-up when the notation disagrees.
function matchDigit(grid, aspect, height) {
  const perDigit = new Array(10).fill(Infinity);
  for (const t of getDigitTemplates(height)) {
    let sum = 0;
    for (let i = 0; i < grid.length; i++) sum += Math.abs(grid[i] - t.grid[i]);
    const score = sum / grid.length + 0.25 * Math.abs(Math.log(aspect / t.aspect));
    perDigit[t.digit] = Math.min(perDigit[t.digit], score);
  }
  const alts = perDigit.map((score, digit) => ({ digit, score })).sort((a, b) => a.score - b.score);
  return { digit: alts[0].digit, score: alts[0].score, alts };
}

// ---------------------------------------------------------------------------
// Note heads in the notation staff
//
// Note heads are the only solid blobs of about one staff space: after filling
// small enclosed holes (hollow half / whole note heads, the space between
// stacked beams) and shrinking all ink by ~0.2 spaces from every side, stems,
// (No gap closing before that: it welds small fingering digits printed right
// next to a head into one blob that is too wide to be a head.)
// staff lines, ledger lines, ties and text vanish, while heads survive as
// small cores. Beams survive too, but as long bars, and are dropped by size.
// Returns { heads: [{ x, y, pos, hollow, x0, y0, x1, y1 }], dots: [{ x, y }] }
// where pos is the staff position in half spaces above the bottom line
// (0 = bottom line, 1 = first space, -2 = first ledger line below).

function detectHeads({ w, dark }, staff, yMax) {
  const sp = staff.spacing;
  const X0 = staff.x0, X1 = staff.x1;
  const Y0 = Math.max(0, Math.round(staff.lines[0] - 6 * sp));
  const Y1 = Math.min(Math.round(yMax), Math.round(staff.lines[4] + 6 * sp));
  const W = X1 - X0 + 1, H = Y1 - Y0 + 1;
  const ink = (x, y) => dark[(y + Y0) * w + x + X0];

  // Summed-area table, so "is this whole box inked?" is O(1).
  const sat = (get) => {
    const S = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += get(x, y);
        S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row;
      }
    }
    return S;
  };
  const boxSum = (S, x, y, r) => {
    const xa = Math.max(0, x - r), ya = Math.max(0, y - r);
    const xb = Math.min(W - 1, x + r), yb = Math.min(H - 1, y + r);
    return S[(yb + 1) * (W + 1) + xb + 1] - S[ya * (W + 1) + xb + 1] - S[(yb + 1) * (W + 1) + xa] + S[ya * (W + 1) + xa];
  };

  // 1. Remove the staff lines (a line pixel stays only where ink continues
  //    right above and below it, i.e. inside a note head), so that the spaces
  //    between lines and stems are no longer enclosed. Then fill small,
  //    compact enclosed paper areas: the slanted hole of a half note (about
  //    1.2 x 0.8 spaces, area 0.5).
  const lineRow = new Set();
  for (const L of staff.lines) {
    for (let y = Math.floor(L) - 2; y <= Math.ceil(L) + 2; y++) {
      let c = 0;
      for (let x = staff.x0; x <= staff.x1; x++) c += dark[y * w + x];
      if (c >= 0.5 * W) lineRow.add(y - Y0);
    }
  }
  const solid = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let ya = y, yb = y;
    while (lineRow.has(ya)) ya--;
    while (lineRow.has(yb)) yb++;
    for (let x = 0; x < W; x++) {
      solid[y * W + x] = lineRow.has(y) ? (ya >= 0 && yb < H && ink(x, ya) && ink(x, yb) ? 1 : 0) : ink(x, y);
    }
  }
  const maxHole = 0.75 * sp * sp;
  const seen = new Uint8Array(W * H);
  const stack = [];
  for (let i = 0; i < W * H; i++) {
    if (solid[i] || seen[i]) continue;
    const area = [];
    let border = false;
    let ax0 = W, ay0 = H, ax1 = -1, ay1 = -1;
    seen[i] = 1;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop();
      area.push(j);
      const x = j % W, y = (j / W) | 0;
      ax0 = Math.min(ax0, x); ax1 = Math.max(ax1, x);
      ay0 = Math.min(ay0, y); ay1 = Math.max(ay1, y);
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) border = true;
      for (const k of [j - 1, j + 1, j - W, j + W]) {
        if (k < 0 || k >= W * H || solid[k] || seen[k]) continue;
        if ((k === j - 1 && x === 0) || (k === j + 1 && x === W - 1)) continue;
        seen[k] = 1;
        stack.push(k);
      }
    }
    const compact = ax1 - ax0 + 1 <= 1.3 * sp && ay1 - ay0 + 1 <= 0.9 * sp;
    if (!border && compact && area.length < maxHole) for (const j of area) solid[j] = 1;
  }

  // Dots (augmentation dots, but also staccato dots; the caller decides by
  // position): small, roundish, solid blobs.
  const dots = [];
  const dotSeen = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (!solid[i] || dotSeen[i]) continue;
    let n = 0, x0 = W, y0 = H, x1 = -1, y1 = -1;
    dotSeen[i] = 1;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop();
      n++;
      const x = j % W, y = (j / W) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const k of [j - 1, j + 1, j - W, j + W]) {
        if (k < 0 || k >= W * H || !solid[k] || dotSeen[k]) continue;
        if ((k === j - 1 && x === 0) || (k === j + 1 && x === W - 1)) continue;
        dotSeen[k] = 1;
        stack.push(k);
      }
    }
    const dw = (x1 - x0 + 1) / sp, dh = (y1 - y0 + 1) / sp;
    if (dw >= 0.2 && dw <= 0.6 && dh >= 0.2 && dh <= 0.6 && n / ((x1 - x0 + 1) * (y1 - y0 + 1)) >= 0.6) {
      dots.push({ x: (x0 + x1) / 2 + X0, y: (y0 + y1) / 2 + Y0 });
    }
  }

  // 2. Shrink by r2: keep pixels whose whole (2 r2 + 1)^2 box is ink.
  const r2 = Math.max(2, Math.round(0.22 * sp));
  const S2 = sat((x, y) => solid[y * W + x]);
  const full2 = (2 * r2 + 1) ** 2;
  const core = new Uint8Array(W * H);
  for (let y = r2; y < H - r2; y++) for (let x = r2; x < W - r2; x++) core[y * W + x] = boxSum(S2, x, y, r2) === full2 ? 1 : 0;

  // 3. Core blobs of note-head size are heads.
  const label = new Uint8Array(W * H);
  const heads = [];
  for (let i = 0; i < W * H; i++) {
    if (!core[i] || label[i]) continue;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    label[i] = 1;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop();
      const x = j % W, y = (j / W) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const k of [j - 1, j + 1, j - W, j + W]) {
        if (k >= 0 && k < W * H && core[k] && !label[k]) {
          label[k] = 1;
          stack.push(k);
        }
      }
    }
    const hw = (x1 - x0 + 1 + 2 * r2) / sp, hh = (y1 - y0 + 1 + 2 * r2) / sp;
    if (hw < 0.9 || hw > 2 || hh < 0.6 || hh > 3) continue;
    // Chord heads a third apart touch and form one tall blob: split it into
    // stacked heads one space apart (a head is ~0.95 spaces tall).
    const HEAD = 0.95;
    const k = 1 + Math.max(0, Math.round((hh - HEAD) / 1.0));
    const top = y0 - r2, step = k > 1 ? ((hh - HEAD) * sp) / (k - 1) : 0;
    const cx = (x0 + x1) / 2;
    for (let j = 0; j < k; j++) {
      const cy = k === 1 ? (y0 + y1) / 2 : top + (HEAD * sp) / 2 + j * step;
      // Hollow heads: little original ink around the center.
      let n = 0, inked = 0;
      const rc = Math.max(1, Math.round(0.2 * sp));
      for (let y = Math.round(cy) - rc; y <= Math.round(cy) + rc; y++) {
        for (let x = Math.round(cx) - rc; x <= Math.round(cx) + rc; x++) {
          n++;
          inked += ink(x, y);
        }
      }
      const half = k === 1 ? (y1 - y0) / 2 + r2 : (HEAD * sp) / 2;
      heads.push({
        x: cx + X0,
        y: cy + Y0,
        pos: Math.round((staff.lines[4] - (cy + Y0)) / (sp / 2)),
        hollow: inked / n < 0.7,
        x0: x0 - r2 + X0, y0: cy - half + Y0, x1: x1 + r2 + X0, y1: cy + half + Y0,
      });
    }
  }
  heads.sort((a, b) => a.x - b.x || a.y - b.y);
  return { heads, dots };
}

// ---------------------------------------------------------------------------
// Pitch cross-check: TAB fret vs. notation note head
//
// The tab gives a pitch directly (open string + fret, standard tuning). Guitar
// music is written an octave above sounding pitch in a treble clef, so that
// pitch must sit at a known staff position. Accidentals and the key signature
// only move a note sideways in pitch, not up or down on the staff, so we check
// the staff position for both spellings (sharp and flat) and ignore them.
//   ok        a head at the fret's x sits where the tab pitch says
//   corrected the read digit disagreed, but the runner-up digit agrees
//   mismatch  heads at that x, none at the expected position
//   no-head   no head found at that x (e.g. a rest in that voice, a tie)
// Sets on every note: midi, check, head (the matched head, if any).

const OPEN_STRINGS = [64, 59, 55, 50, 45, 40]; // string 1..6: E4 B3 G3 D3 A2 E2

function staffPositions(writtenMidi) {
  const octave = Math.floor(writtenMidi / 12) - 1;
  const pc = writtenMidi % 12;
  const SHARP = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6]; // C C# D D# E F F# G G# A A# B
  const FLAT = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6]; //  C Db D Eb E F Gb G Ab A Bb B
  const E4 = 4 * 7 + 2; // the bottom line of the treble staff
  return new Set([octave * 7 + SHARP[pc] - E4, octave * 7 + FLAT[pc] - E4]);
}

// A piece's tuning, as found by estimateTuning, per string in semitones:
//   match: where the notation shows a fret's pitch, relative to standard
//          tuning written an octave up (capo or tuning as notated; -12 if the
//          notation is at sounding pitch);
//   sound: the string's offset from the others (alternate tunings such as
//          drop D or DADGAD). A capo or a tuning that moves all strings
//          alike can't be told from the notation (Guitar Pro, for one,
//          notates a half-step-down piece as if in standard tuning), so no
//          uniform shift is added to the sound.
const STANDARD_TUNING = { match: [0, 0, 0, 0, 0, 0], sound: [0, 0, 0, 0, 0, 0] };
const soundingMidi = (tab, string, fret) => OPEN_STRINGS[string - 1] + fret + (tab.tuning || STANDARD_TUNING).sound[string - 1];
const writtenMidi = (tab, string, fret) => OPEN_STRINGS[string - 1] + fret + (tab.tuning || STANDARD_TUNING).match[string - 1] + 12;

function checkPitches(tab, heads) {
  // Heads a second apart sit on opposite sides of the stem, so allow up to
  // one staff space sideways; take the closest fitting head.
  const reach = 1.0 * tab.notation.spacing;
  const claimed = new Set();
  const nearOf = (n) => heads.filter((h) => Math.abs(h.x - n.x) <= reach).sort((a, b) => Math.abs(a.x - n.x) - Math.abs(b.x - n.x));
  const at = (n, fret) => nearOf(n).find((h) => !claimed.has(h) && staffPositions(writtenMidi(tab, n.string, fret)).has(h.pos));

  // Running again (with another tuning): undo the previous run's choices.
  for (const n of tab.notes) {
    if (n.readAs !== undefined) n.fret = n.readAs;
    delete n.readAs;
    n.head = undefined;
    n.check = undefined;
  }

  // Pass 1: notes whose read fret fits a head.
  for (const n of tab.notes) {
    n.midi = soundingMidi(tab, n.string, n.fret);
    n.head = at(n, n.fret);
    if (n.head) {
      n.check = 'ok';
      claimed.add(n.head);
    }
  }
  // Pass 2: for the rest, weigh every readable digit: how close its match
  // was to the best one, whether it fits a head no other note explains, and
  // whether it is playable with the notes sounding with it.
  for (const n of tab.notes) {
    if (n.head) continue;
    const alt = consistencyOn ? bestFret(tab, n, (d) => !!at(n, d)) : (n.alts || []).find(
      (a) => a.digit !== n.fret && a.score <= MAX_SCORE && a.score - n.score <= 0.05 && at(n, a.digit),
    );
    if (alt && at(n, alt.digit)) {
      n.readAs = n.fret;
      n.fret = alt.digit;
      n.midi = soundingMidi(tab, n.string, n.fret);
      n.head = at(n, n.fret);
      n.check = 'corrected';
      claimed.add(n.head);
    } else {
      n.check = nearOf(n).length ? 'mismatch' : 'no-head';
    }
  }
}

// ---------------------------------------------------------------------------
// Time signature
//
// Two digits stacked in a notation staff, at its start or wherever the meter
// changes: the top one fills the upper two spaces, the bottom one the lower
// two. Clef, sharps / flats and stems reach beyond those halves and are
// dropped by the same "continues outside the band" test as the TAB clef;
// note heads are too short. Digits are read with the fret-digit templates.
// Returns [{ x, num, den, beats }] (beats = quarter notes per bar), by x.

function detectTimeSignature({ w, dark }, staff) {
  const sp = staff.spacing;
  const L = staff.lines;
  const xEnd = staff.x1;
  const lineRow = new Set();
  for (const l of L) {
    for (let y = Math.floor(l) - 2; y <= Math.ceil(l) + 2; y++) {
      let c = 0;
      for (let x = staff.x0; x <= staff.x1; x++) c += dark[y * w + x];
      if (c >= 0.5 * (staff.x1 - staff.x0 + 1)) lineRow.add(y);
    }
  }
  const ink = (x, y) => !lineRow.has(y) && dark[y * w + x];
  const digitInk = (x, y) => {
    if (!lineRow.has(y)) return dark[y * w + x];
    let ya = y, yb = y;
    while (lineRow.has(ya)) ya--;
    while (lineRow.has(yb)) yb++;
    return dark[ya * w + x] && dark[yb * w + x];
  };
  // The two digits meet at the middle line, so only the band's outer edge is
  // checked for glyphs reaching beyond it.
  const readBand = (yTop, yBot, outerY) => {
    const found = [];
    let run = null;
    const finish = () => {
      if (!run) return;
      let top = Infinity, bottom = -Infinity, outside = false;
      for (let x = run.x0; x <= run.x1; x++) {
        for (let y = yTop; y <= yBot; y++) if (ink(x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
        if (ink(x, outerY)) outside = true;
      }
      const h = bottom - top + 1, wd = run.x1 - run.x0 + 1;
      if (!outside && h >= 1.5 * sp && wd >= 0.5 * sp && wd <= 2 * sp) {
        const box = { x0: run.x0, y0: top, w: wd, h };
        const best = matchDigit(sampleGrid(digitInk, box), wd / h, h);
        if (best.score <= MAX_SCORE) found.push({ x: run.x0 + wd / 2, digit: best.digit });
      }
      run = null;
    };
    for (let x = staff.x0; x <= xEnd; x++) {
      let c = 0;
      for (let y = yTop; y <= yBot; y++) c += ink(x, y);
      if (c) {
        if (run) run.x1 = x;
        else run = { x0: x, x1: x };
      } else finish();
    }
    finish();
    return found;
  };
  const upper = readBand(Math.round(L[0]), Math.round(L[2]), Math.round(L[0] - 0.2 * sp));
  const lower = readBand(Math.round(L[2]), Math.round(L[4]), Math.round(L[4] + 0.2 * sp));
  const found = [];
  for (const u of upper) {
    const d = lower.find((l) => Math.abs(l.x - u.x) <= 0.7 * sp);
    if (d && [2, 4, 8, 16].includes(d.digit) && u.digit > 0) found.push({ x: u.x, num: u.digit, den: d.digit, beats: (u.digit * 4) / d.digit });
  }
  return found;
}

// ---------------------------------------------------------------------------
// Weighing the evidence for a fret
//
// The glyph reader gives each single digit a score per digit (lower is
// better; MAX_SCORE is the cut-off). Instead of taking a runner-up only when
// it is within a fixed margin and fits a head, every digit within reach is
// weighed: its score distance from the best (one point per 0.05), plus 2 if
// it fits a note head in the notation, plus 1 if it is playable with the
// other fretted notes at the same moment (within a 4-fret span, or open).
// The read digit stays unless another one wins by more than half a point.
// ?consistency=off goes back to the fixed rule (and keeps bar repairs off).

const consistencyOn = new URLSearchParams(location.search).get('consistency') !== 'off';
// Bar repairs (see repairVoice): 'triplets' by default; ?repair=all also
// changes a single wrong value, ?repair=off none.
const repairMode = consistencyOn ? new URLSearchParams(location.search).get('repair') || 'triplets' : 'off';
const repairOn = repairMode !== 'off';
// Voices that don't fill the bar (placeNotationBar), ?voicefix=:
//   'lead' (default): a merged second voice (overfull voices) and a missing
//     rest at the start of a short voice;
//   'all': the missing rest may also be anywhere else in the voice;
//   'overfull' / 'short': only one kind; 'off': neither.
// On the validation sets 'lead' and 'overfull' do best (PDMX rhythm 68.8 ->
// 70.1 %); a rest anywhere fits wrong places by chance. 'lead' also fixes
// off-beat chords after an unread rest (Gymnopédie's left hand).
const voiceFix = new URLSearchParams(location.search).get('voicefix') || 'lead';

function playable(tab, n, fret) {
  if (fret === 0) return true;
  const sp = tab.spacing;
  const others = tab.notes.filter((m) => m !== n && m.string !== n.string && Math.abs(m.x - n.x) < 0.6 * sp && m.fret > 0);
  return others.every((m) => Math.abs(m.fret - fret) <= 4);
}

// Returns { digit } of the better fret, or null to keep the read one.
function bestFret(tab, n, fitsHead) {
  if (!n.alts || n.fret > 9) return null;
  const value = (a) => -(a.score - n.score) / 0.05 + (fitsHead && fitsHead(a.digit) ? 2 : 0) + (playable(tab, n, a.digit) ? 1 : 0);
  const mine = n.alts.find((a) => a.digit === n.fret) || { digit: n.fret, score: n.score };
  let best = null;
  for (const a of n.alts) {
    if (a.digit === n.fret || a.score > MAX_SCORE + 0.1) continue;
    if (value(a) > value(mine) + 0.5 && (!best || value(a) > value(best))) best = a;
  }
  return best;
}

// Tab rows without notation: playability alone, and no two numbers on one
// string at the same moment (the worse match goes).
function tidyFrets(tab) {
  const sp = tab.spacing;
  const drop = new Set();
  for (const n of tab.notes) {
    for (const m of tab.notes) {
      if (m !== n && m.string === n.string && Math.abs(m.x - n.x) < 0.3 * sp && !drop.has(n) && (m.score > n.score || (m.score === n.score && m.x > n.x))) drop.add(m);
    }
  }
  tab.notes = tab.notes.filter((n) => !drop.has(n));
  if (tab.notation) return;
  for (const n of tab.notes) {
    const alt = bestFret(tab, n, null);
    if (alt) {
      n.readAs = n.fret;
      n.fret = alt.digit;
      n.check = 'corrected';
    }
  }
}

// ---------------------------------------------------------------------------
// Tuning and capo
//
// The tab says which fret on which string; the notation says which pitch.
// With a capo or another tuning the two disagree by a fixed number of
// semitones (per string), and then almost every fret fails the cross-check
// above — which also costs those notes their rhythm, since a note's timing
// comes from its matched head. So the offset is estimated once per piece.
//
// A head only gives a letter (its staff position), not the accidental, so
// each note fits three neighbouring offsets (natural, sharp, flat) and
// counting fits can't tell them apart. But under the right offset each
// letter keeps the same accidental throughout (the key signature: F always
// sharp in G major), while a wrong one scatters them. So for every offset
// from -17 to +9 the notes near a head give (letter, accidental) pairs, and
// the offset scores the notes whose letter has its most common accidental.
//   - The best offset over all strings wins if it explains at least half
//     the notes and clearly more than standard tuning does.
//   - A single string keeps its own offset (drop D, DADGAD, ...) when it has
//     enough notes and its own offset clearly explains more of them under the
//     piece's key profile.
// ?tuning=off keeps standard tuning.

const tuningOn = new URLSearchParams(location.search).get('tuning') !== 'off';
const LETTER_SEMIS = [0, 2, 4, 5, 7, 9, 11]; // C D E F G A B

function estimateTuning(tabs) {
  const OFFSETS = Array.from({ length: 27 }, (_, i) => i - 17);
  // obs[s]: per note on string s, its fret and the heads near it.
  const obs = Array.from({ length: 6 }, () => []);
  for (const tab of tabs) {
    if (!tab.notation) continue;
    const reach = tab.notation.spacing;
    for (const n of tab.notes) {
      const near = tab.notation.heads.filter((h) => Math.abs(h.x - n.x) <= reach);
      if (near.length) obs[n.string - 1].push({ fret: n.readAs ?? n.fret, pos: near.map((h) => h.pos) });
    }
  }
  const total = obs.reduce((a, o) => a + o.length, 0);
  if (total < 10) return { ...STANDARD_TUNING, evidence: total };

  // The (letter, accidental) a note would have under offset o, or null.
  const spell = (s, fret, positions, o) => {
    const q = OPEN_STRINGS[s] + fret + o + 12;
    let best = null;
    for (const p of positions) {
      const d = p + 30; // diatonic steps from C0 (30 = E4, the bottom line)
      const natural = 12 * (Math.floor(d / 7) + 1) + LETTER_SEMIS[d % 7];
      const alt = q - natural;
      if (Math.abs(alt) <= 1 && (!best || Math.abs(alt) < Math.abs(best.alt))) best = { letter: d % 7, alt };
    }
    return best;
  };
  // Per offset: counts per letter and accidental, over the given strings.
  const profile = (o, strings) => {
    const c = Array.from({ length: 7 }, () => new Map());
    for (const s of strings) for (const ob of obs[s]) {
      const sp = spell(s, ob.fret, ob.pos, o);
      if (sp) c[sp.letter].set(sp.alt, (c[sp.letter].get(sp.alt) || 0) + 1);
    }
    return c;
  };
  const consistent = (c) => c.reduce((a, m) => a + Math.max(0, ...m.values()), 0);
  const ALL = [0, 1, 2, 3, 4, 5];
  const scores = new Map(OFFSETS.map((o) => [o, consistent(profile(o, ALL))]));
  let best = 0;
  for (const o of OFFSETS) if (scores.get(o) > scores.get(best) || (scores.get(o) === scores.get(best) && Math.abs(o) < Math.abs(best))) best = o;
  if (best !== 0 && (scores.get(best) < 0.5 * total || scores.get(best) < 1.3 * scores.get(0))) best = 0;

  // Per string: notes whose accidental agrees with the piece's key profile.
  const key = profile(best, ALL).map((m) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0);
  const fits = (s, o) => obs[s].filter((ob) => { const sp = spell(s, ob.fret, ob.pos, o); return sp && sp.alt === key[sp.letter]; }).length;
  const match = new Array(6).fill(best);
  for (const s of ALL) {
    if (obs[s].length < 8) continue;
    let own = best;
    for (const o of OFFSETS) if (fits(s, o) > fits(s, own)) own = o;
    if (own !== best && fits(s, own) >= 1.5 * fits(s, best) && fits(s, own) >= 0.6 * obs[s].length) match[s] = own;
  }
  // Sound: only how the strings differ from each other (see STANDARD_TUNING).
  const counts = new Map();
  for (const o of match) counts.set(o, (counts.get(o) || 0) + 1);
  const common = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  return { match, sound: match.map((o) => o - common), evidence: total, explained: Math.round((100 * scores.get(best)) / total) };
}

// Capo and tuning as printed on the page ("Capo 2", "Capo II", "Drop D",
// "Tuning: D A D G B E", "½ step down"). The notation can't show a capo or a
// tuning that moves all strings alike; the text can. Returns
// { capo, strings } (strings: per-string offsets from standard, string 1
// first) with null where nothing was found.
const NOTE_SEMIS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10, XI: 11, XII: 12 };

function pageLines(items) {
  const sorted = [...items].sort((a, b) => a.base - b.base || a.x0 - b.x0);
  const lines = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(it.base - last.base) < 0.5 * it.size) last.parts.push(it);
    else lines.push({ base: it.base, parts: [it] });
  }
  return lines.map((l) => l.parts.sort((a, b) => a.x0 - b.x0).map((p) => p.str).join(' ').replace(/\s+/g, ' '));
}

function printedTuning(pageTexts) {
  const out = { capo: null, strings: null };
  for (const items of pageTexts || []) {
    for (const line of pageLines(items)) {
      if (out.capo === null) {
        const m = /\b(?:capo|kapo(?:daster)?)\.?\s*(?:on|at|auf|:|=)?\s*(?:fret|bund)?\.?\s*(\d{1,2}|[IVX]{1,4})\b/i.exec(line);
        if (m) {
          const v = /^\d+$/.test(m[1]) ? Number(m[1]) : ROMAN[m[1].toUpperCase()];
          if (v >= 1 && v <= 12) out.capo = v;
        }
      }
      if (out.strings === null) {
        const t = /\b(?:tuning|stimmung)\s*[:=]?\s*((?:[A-G](?:#|b|♯|♭)?[\s,-]*){6})/i.exec(line);
        if (t) {
          const notes = [...t[1].matchAll(/([A-G])(#|b|♯|♭)?/g)].map((m) => NOTE_SEMIS[m[1]] + (m[2] === '#' || m[2] === '♯' ? 1 : m[2] ? -1 : 0));
          if (notes.length === 6) {
            // Written low string first; nearest offset from E A D G B E.
            const std = [4, 9, 2, 7, 11, 4];
            const off = notes.map((n, k) => ((((n - std[k]) % 12) + 18) % 12) - 6);
            if (off.every((o) => o >= -5 && o <= 5)) out.strings = off.reverse();
          }
        } else if (/\bdrop\s*d\b/i.test(line)) out.strings = [0, 0, 0, 0, 0, -2];
        else if (/\b(?:half|½|1\/2)[\s-]*step[\s-]*down\b|\btune[sd]?\s*down\s*(?:a\s*)?(?:half|½|1\/2)[\s-]*(?:a\s*)?step|\bE♭\s*tuning\b|\bEb\s*(?:standard|tuning)\b/i.test(line)) out.strings = [-1, -1, -1, -1, -1, -1];
        else if (/\btune[sd]?\s*down\s*(?:a\s*)?(?:whole|1|one|full)[\s-]*step/i.test(line)) out.strings = [-2, -2, -2, -2, -2, -2];
      }
    }
    // Guitar Pro lists only the strings that differ: "1 = D", "6 = C".
    if (out.strings === null) {
      const std = [4, 11, 7, 2, 9, 4]; // string 1..6: E B G D A E
      const found = new Array(6).fill(0);
      let any = false;
      for (const line of pageLines(items)) {
        for (const m of line.matchAll(/(?:^|\s)([1-6])\s*=\s*([A-G])\s*(♯|#|♭|b)?(?=\s|$)/g)) {
          const pc = NOTE_SEMIS[m[2]] + (m[3] === '#' || m[3] === '♯' ? 1 : m[3] ? -1 : 0);
          const k = Number(m[1]) - 1;
          found[k] = ((((pc - std[k]) % 12) + 18) % 12) - 6;
          any = true;
        }
      }
      if (any && found.every((o) => o >= -5 && o <= 5)) out.strings = found;
    }
  }
  return out;
}

// Estimate the tuning and redo the pitch cross-check and every note's pitch
// with it. The sound gets the printed tuning and capo where the page has
// them; otherwise the estimated differences between strings.
function applyTuning(tabs, printed = { capo: null, strings: null }) {
  const tuning = tuningOn ? estimateTuning(tabs) : { ...STANDARD_TUNING };
  if (tuningOn) {
    const base = printed.strings || tuning.sound;
    tuning.sound = base.map((o) => o + (printed.capo || 0));
    tuning.printed = printed;
  }
  for (const tab of tabs) {
    tab.tuning = tuning;
    if (consistencyOn) tidyFrets(tab);
    if (tab.notation) checkPitches(tab, tab.notation.heads);
    else for (const n of tab.notes) n.midi = soundingMidi(tab, n.string, n.fret);
  }
  return tuning;
}

// ---------------------------------------------------------------------------
// Note values
//
// A head's value comes from its shape: hollow without stem = whole (4 beats),
// hollow with stem = half (2), filled = quarter (1), halved for every beam or
// flag at the stem tip; an augmentation dot right of the head adds half.
// Sets on the head: stem ('up' | 'down' | null), stemX, beams, dotted, value.

function readNoteShape({ w, dark }, staff, h) {
  const sp = staff.spacing;
  const D = (x, y) => dark[Math.round(y) * w + Math.round(x)];

  // Stem: the longest vertical ink run leaving the head, up from its right
  // edge or down from its left edge.
  let up = { len: 0 }, down = { len: 0 };
  for (let x = Math.round(h.x1 - 0.3 * sp); x <= Math.round(h.x1 + 0.1 * sp); x++) {
    let n = 0;
    while (D(x, h.y - 0.2 * sp - n)) n++;
    if (n > up.len) up = { len: n, x };
  }
  for (let x = Math.round(h.x0 - 0.1 * sp); x <= Math.round(h.x0 + 0.3 * sp); x++) {
    let n = 0;
    while (D(x, h.y + 0.2 * sp + n)) n++;
    if (n > down.len) down = { len: n, x };
  }
  h.stem = null;
  h.beams = 0;
  if (Math.max(up.len, down.len) >= 2 * sp) {
    const s = up.len >= down.len ? up : down;
    h.stem = s === up ? 'up' : 'down';
    h.stemX = s.x;
    const tip = s === up ? h.y - 0.2 * sp - s.len : h.y + 0.2 * sp + s.len;
    // Beams and flags: ink runs right beside the stem, counted from the tip
    // back toward the head. A beam is ~0.5 spaces thick with ~0.25 between
    // beams, so 1.4 spaces hold three; looking further reaches other heads
    // and fingering digits. Staff lines and ties are too thin to count. (A
    // slur touching the outer beam just makes that run thicker.)
    const toward = s === up ? 1 : -1;
    const reach = 1.4 * sp;
    let run = 0;
    for (let d = -0.1 * sp; d <= reach; d++) {
      const y = tip + toward * d;
      const inked = [-0.45, -0.35, 0.35, 0.45].some((dx) => D(s.x + dx * sp, y));
      if (inked) run++;
      if (!inked || d + 1 > reach) {
        if (run >= 0.25 * sp) h.beams++;
        run = 0;
      }
    }
  }

  // Augmentation dot: right after the head, at most a space above or below
  // (a head on a line has its dot in the space above).
  h.dotted = (staff.dots || []).some(
    (d) => d.x > h.x1 + 0.05 * sp && d.x < h.x1 + 1.3 * sp && Math.abs(d.y - h.y) <= 0.75 * sp,
  );
  const base = h.hollow ? (h.stem ? 2 : 4) : 1 / 2 ** h.beams;
  h.value = base * (h.dotted ? 1.5 : 1);
}

// ---------------------------------------------------------------------------
// Rhythm net
//
// For bars the rules can't time exactly (voices that don't add up, tab rows
// without notation), a small net places each event (the fret numbers at one
// x) in time. It sees what the pipeline sees: x positions and gaps, chord
// sizes, the matched heads' values, stems, beams and dots, and the rules' own
// onset guess. Trained on PDMX scores (public domain / CC0 MuseScore
// engravings) whose MusicXML gives the true onsets; see ml/rhythm.html.
//
// Net: 1D convolutions over the bar's events (each sees its neighbours),
// one probability per onset on a grid of 1/12 beat (16ths and triplets).
// Decoding picks strictly rising onsets inside the bar with the highest
// total log-probability. Trained in PyTorch (ml/rhythm_train.py), exported
// to ml/model/rhythm-net.onnx and run with onnxruntime-web (WebAssembly);
// without the file, or with ?rhythm=off, the rules' timing stays.

const RHYTHM_GRID = 12; // steps per beat
const RHYTHM_MAX = 6 * RHYTHM_GRID; // bars up to 6 beats
const RHYTHM_F = 19; // features per event
let rhythmNet = null; // { session } once the ONNX model is loaded

const RHYTHM_MODEL = 'ml/model/rhythm-net.onnx';
const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';

// onnxruntime-web (WebAssembly), loaded only when there is a model to run.
async function loadOrt() {
  if (typeof ort === 'undefined') {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = ORT_CDN + 'ort.min.js';
      s.onload = res;
      s.onerror = () => rej(new Error('could not load onnxruntime-web'));
      document.head.appendChild(s);
    });
  }
  ort.env.wasm.wasmPaths = ORT_CDN;
}

const rhythmNetReady = (async () => {
  if (new URLSearchParams(location.search).get('rhythm') === 'off') return;
  try {
    // ?rhythmModel=path loads another model (to compare trained variants).
    const file = new URLSearchParams(location.search).get('rhythmModel') || RHYTHM_MODEL;
    const r = await fetch(new URL(file, document.currentScript?.src || location.href));
    if (!r.ok) return;
    const model = new Uint8Array(await r.arrayBuffer());
    await loadOrt();
    rhythmNet = { session: await ort.InferenceSession.create(model, { executionProviders: ['wasm'] }) };
  } catch (e) {
    console.warn('rhythm net not loaded:', e);
  }
})();

// A bar's events: fret numbers grouped by x (within 0.3 string spacings).
function rhythmEvents(tab, bar) {
  const sp = tab.spacing;
  const notes = tab.notes.filter((n) => n.x > bar.x0 && n.x < bar.x1).sort((a, c) => a.x - c.x);
  const events = [];
  for (const n of notes) {
    const last = events[events.length - 1];
    if (last && n.x - last.x <= 0.3 * sp) {
      last.notes.push(n);
      last.x = last.notes.reduce((a, m) => a + m.x, 0) / last.notes.length;
    } else events.push({ x: n.x, notes: [n] });
  }
  return events;
}

// Features of each event (T x RHYTHM_F), b: the bar's timing info.
function rhythmFeatures(tab, b, events) {
  const sp = tab.spacing, W = b.bar.x1 - b.bar.x0, L = b.length, T = events.length;
  const f = new Float32Array(T * RHYTHM_F);
  const clip = (v, a, z) => Math.max(a, Math.min(z, v));
  events.forEach((e, i) => {
    const prev = i ? events[i - 1].x : b.bar.x0, next = i < T - 1 ? events[i + 1].x : b.bar.x1;
    const heads = e.notes.map((n) => n.head).filter(Boolean);
    const onset = Math.min(...e.notes.map((n) => (n.onset ?? b.start) - b.start));
    const dur = Math.min(...e.notes.map((n) => n.duration ?? 0));
    const v = [
      (e.x - b.bar.x0) / W,
      clip((e.x - prev) / sp, 0, 8) / 8,
      clip((next - e.x) / sp, 0, 8) / 8,
      (e.x - prev) / W,
      (next - e.x) / W,
      e.notes.length / 6,
      clip(onset / L, 0, 1),
      clip(dur / L, 0, 1),
      heads.length ? 1 : 0,
      heads.length ? clip(Math.log2(Math.min(...heads.map((h) => h.value || 1))) + 4, 0, 8) / 8 : 0,
      heads.some((h) => h.dotted) ? 1 : 0,
      heads.length ? clip(Math.max(...heads.map((h) => h.beams || 0)), 0, 4) / 4 : 0,
      heads.some((h) => h.stem === 'up') ? 1 : heads.some((h) => h.stem === 'down') ? -1 : 0,
      b.status === 'tab-only' ? 1 : 0,
      b.status === 'complete' || b.status === 'repaired' ? 1 : 0,
      L / 6,
      T / 32,
      T > 1 ? i / (T - 1) : 0,
      Math.max(...e.notes.map((n) => n.string)) / 6,
    ];
    f.set(v, i * RHYTHM_F);
  });
  return f;
}

// The net's logits for one bar (T events x RHYTHM_MAX onset steps).
async function runRhythmNet(x, T) {
  const out = await rhythmNet.session.run({ x: new ort.Tensor('float32', x, [1, T, RHYTHM_F]) });
  return out.logits.data;
}

// Strictly rising grid onsets below G with the highest total log-softmax.
function decodeOnsets(logits, T, G) {
  const lp = new Float64Array(T * G);
  for (let t = 0; t < T; t++) {
    let m = -Infinity;
    for (let g = 0; g < G; g++) m = Math.max(m, logits[t * RHYTHM_MAX + g]);
    let z = 0;
    for (let g = 0; g < G; g++) z += Math.exp(logits[t * RHYTHM_MAX + g] - m);
    for (let g = 0; g < G; g++) lp[t * G + g] = logits[t * RHYTHM_MAX + g] - m - Math.log(z);
  }
  if (T > G) return null;
  const best = new Float64Array(T * G).fill(-Infinity), from = new Int32Array(T * G);
  for (let g = 0; g < G; g++) best[g] = lp[g];
  for (let t = 1; t < T; t++) {
    let run = -Infinity, arg = -1;
    for (let g = 1; g < G; g++) {
      const p = best[(t - 1) * G + g - 1];
      if (p > run) { run = p; arg = g - 1; }
      if (run > -Infinity) { best[t * G + g] = run + lp[t * G + g]; from[t * G + g] = arg; }
    }
  }
  let g = 0;
  for (let k = 1; k < G; k++) if (best[(T - 1) * G + k] > best[(T - 1) * G + g]) g = k;
  const out = new Array(T);
  for (let t = T - 1; t >= 0; t--) {
    out[t] = g;
    g = from[t * G + g];
  }
  return out;
}

// Net onsets (grid steps per event) for every bar the rules timed as
// 'estimated' or 'tab-only' — on held-out PDMX bars the net beats the rules
// clearly only there; the rules win on bars they could time exactly.
// Returns Map bar -> onsets.
async function rhythmOnsets(tabs) {
  const out = new Map();
  for (const tab of tabs) {
    for (const b of tab.barInfo) {
      if (b.status !== 'estimated' && b.status !== 'tab-only') continue;
      const G = Math.round(b.length * RHYTHM_GRID);
      const events = rhythmEvents(tab, b.bar);
      if (!events.length || G > RHYTHM_MAX) continue;
      const logits = await runRhythmNet(rhythmFeatures(tab, b, events), events.length);
      const onsets = decodeOnsets(logits, events.length, G);
      if (onsets) out.set(b.bar, onsets);
    }
  }
  return out;
}

function applyOnsets(b, onsets) {
  const L = b.length;
  const events = rhythmEvents(b.tab, b.bar);
  if (events.length !== onsets.length) return;
  events.forEach((e, i) => {
    const t = onsets[i] / RHYTHM_GRID;
    const next = i + 1 < events.length ? onsets[i + 1] / RHYTHM_GRID : L;
    for (const n of e.notes) {
      n.onset = b.start + t;
      // Tab-only notes last until the next onset; notes with a head keep
      // their written value unless it would run past the bar.
      n.duration = n.head ? Math.min(n.duration ?? next - t, L - t) : next - t;
    }
  });
  b.status = 'net';
}

// ---------------------------------------------------------------------------
// Timing
//
// Per bar, note heads are grouped into events (heads sharing one stem sound
// together) and the events into voices. Two ways to split are tried: by stem
// direction (two voices: in guitar music the melody has stems up, the bass
// stems down) and as one single voice. A voice whose values add up to a full
// bar is "complete": its onsets are just the running sum. Voices that don't
// add up have rests we don't read; their events are placed in time by
// lining up their x position with the onsets of a complete voice, so rests
// are left as the gaps. With no complete voice, x positions are spread
// evenly over the bar.
//
// Ties: a head with no fret number in the tab, at the same staff position as
// a note that ends exactly where it starts, lengthens that note.
// Tab-only rows (no notation): onsets from x position, each note lasting
// until the next one.
//
// Sets on every tab note: onset, duration (in beats from the first bar, in
// page order). Sets on every tab staff: barInfo [{ start, length, status }],
// status 'complete' | 'aligned' | 'estimated' | 'tab-only'.
// Returns { beatsPerBar, totalBeats }.

function computeTiming(tabs, overrides = null) {
  // Pass 1: events and voice splits for every bar with notation.
  const bars = [];
  for (const tab of tabs) {
    tab.barInfo = tab.bars.map((bar) => {
      const info = { bar, tab, splits: tab.notation ? barSplits(tab, bar) : null };
      bars.push(info);
      return info;
    });
  }

  // Bar length: the usual meter that most bars' largest voice sum matches
  // (4 when nothing matches, e.g. tab-only music).
  const METERS = [4, 3, 2, 6]; // beats (quarter notes): 4/4, 3/4 or 6/8, 2/4, 6/4 or 12/8
  const tally = new Map();
  for (const b of bars) {
    if (!b.splits) continue;
    const top = Math.max(...b.splits.flatMap((s) => s.map((v) => v.sum)));
    if (METERS.includes(top)) tally.set(top, (tally.get(top) || 0) + 1);
  }
  const guessed = tally.size ? [...tally].sort((a, b) => b[1] - a[1] || METERS.indexOf(a[0]) - METERS.indexOf(b[0]))[0][0] : 4;
  // A printed time signature wins over the guess. It holds from the bar it is
  // printed in (or the row's first bar, if printed before it) until the next.
  const printed = tabs.find((t) => t.notation?.timeSig?.length)?.notation.timeSig[0];
  const beatsPerBar = printed ? printed.beats : guessed;

  // Pass 2: onsets.
  let start = 0, meter = beatsPerBar;
  const events = [];
  for (const b of bars) {
    const sigs = b.tab.notation?.timeSig || [];
    const first = b.bar === b.tab.bars[0];
    const here = sigs.filter((s) => s.x < b.bar.x1 && (first || s.x >= b.bar.x0));
    if (here.length) meter = here[here.length - 1].beats;
    b.start = start;
    b.length = meter;
    start += meter;
    if (b.splits) placeNotationBar(b, meter, events);
    else placeTabOnlyBar(b, meter);
    // Bars the rules couldn't time exactly: onsets from the rhythm net.
    const net = overrides?.get(b.bar);
    if (net) applyOnsets(b, net);
  }

  // Pass 3: ties.
  events.sort((a, b) => a.abs - b.abs);
  for (const e of events) {
    const tied = e.heads.filter((h) => !e.notesOf.get(h)?.length);
    for (const h of tied) {
      const prev = events.find(
        (p) => p !== e && Math.abs(p.abs + p.value - e.abs) < 1e-6 && p.heads.some((ph) => ph.pos === h.pos && p.notesOf.get(ph)?.length),
      );
      if (!prev) continue;
      const notes = prev.notesOf.get(prev.heads.find((ph) => ph.pos === h.pos && prev.notesOf.get(ph)?.length));
      for (const n of notes) n.duration += e.value;
      e.notesOf.set(h, notes); // a tie of a tie keeps extending the same notes
    }
  }

  // Playing order: repeat signs send playback back once to the last start
  // repeat (or the beginning). Each bar's notes are laid out again on every
  // pass. (Not handled yet: 1st/2nd endings, D.S. / D.C. / Coda.)
  const order = [];
  for (let i = 0, from = 0, back = new Set(); i < bars.length; ) {
    if (bars[i].bar.repeatStart) from = i;
    order.push(i);
    if (bars[i].bar.repeatEnd && !back.has(i)) {
      back.add(i);
      i = from;
    } else i++;
  }
  // performance: every played note, with the tab note it comes from.
  // timeline: every played bar, with its tab staff and the (beat, x) points
  // the playback caret moves along.
  const performance = [];
  const timeline = [];
  let t = 0;
  for (const i of order) {
    const b = bars[i];
    const notes = b.tab.notes.filter((n) => n.x > b.bar.x0 && n.x < b.bar.x1 && n.onset !== undefined);
    for (const n of notes) performance.push({ midi: n.midi, onset: t + n.onset - b.start, duration: n.duration, note: n, tab: b.tab });
    const points = [[0, b.bar.x0]];
    for (const n of [...notes].sort((a, c) => a.onset - c.onset)) {
      const last = points[points.length - 1];
      const local = n.onset - b.start;
      if (local === last[0]) last[1] = local === 0 ? n.x : (last[1] + n.x) / 2;
      else if (local > last[0] && n.x > last[1]) points.push([local, n.x]);
    }
    points.push([b.length, b.bar.x1]);
    timeline.push({ start: t, length: b.length, bar: b.bar, tab: b.tab, points });
    t += b.length;
  }
  performance.sort((a, c) => a.onset - c.onset || a.midi - c.midi);

  for (const b of bars) {
    delete b.splits;
    delete b.tab;
  }
  return { beatsPerBar, totalBeats: start, playOrder: order, performance, timeline, playedBeats: t };
}

// The two ways to split a bar's heads into voices; each voice is a list of
// events { x, heads, value } sorted by x, plus its sum.
function barSplits(tab, bar) {
  const sp = tab.notation.spacing;
  const matched = new Set(tab.notes.map((n) => n.head).filter(Boolean));
  // Heads without a fret number count only if they look like real notes (a
  // stem, inside the staff range): they are tied continuations. Text and
  // symbols above the staff can look like hollow heads.
  const heads = tab.notation.heads.filter(
    (h) => h.x > bar.x0 && h.x < bar.x1 && (matched.has(h) || (h.stem && h.pos >= -12 && h.pos <= 14)),
  );
  const group = (hs, key, tol) => {
    const out = [];
    for (const h of [...hs].sort((a, b) => key(a) - key(b))) {
      const last = out[out.length - 1];
      if (last && Math.abs(key(h) - last.key) <= tol) last.heads.push(h);
      else out.push({ key: key(h), heads: [h] });
    }
    return out.map((e) => ({
      x: e.heads.reduce((a, h) => a + h.x, 0) / e.heads.length,
      heads: e.heads,
      value: Math.min(...e.heads.map((h) => h.value)),
    }));
  };
  const voice = (events) => Object.assign(events.sort((a, b) => a.x - b.x), { sum: events.reduce((a, e) => a + e.value, 0) });
  // Rests (read from a music font): events without heads, a fresh copy per split.
  const rests = (tab.notation.rests || []).filter((r) => r.x > bar.x0 && r.x < bar.x1);
  const restEvent = (r) => ({ x: r.x, y: r.y, heads: [], value: r.value, rest: true, wholeBar: r.wholeBar });

  const single = [voice([...group(heads, (h) => h.x, 0.5 * sp), ...rests.map(restEvent)])];
  const ups = heads.filter((h) => h.stem === 'up'), downs = heads.filter((h) => h.stem === 'down');
  if (!ups.length || !downs.length) return [single];
  const up = group(ups, (h) => h.stemX, 0.4 * sp);
  const down = group(downs, (h) => h.stemX, 0.4 * sp);
  // Stemless heads (whole notes) join the voice that is shorter so far.
  const sum = (es) => es.reduce((a, e) => a + e.value, 0);
  for (const e of group(heads.filter((h) => !h.stem), (h) => h.x, 0.5 * sp)) (sum(up) <= sum(down) ? up : down).push(e);
  // With two voices, the upper voice's rests are printed high, the lower's low.
  const mid = tab.notation.lines[2];
  for (const r of rests) {
    const e = restEvent(r);
    if (r.y < mid - 0.25 * sp) up.push(e);
    else if (r.y > mid + 0.25 * sp) down.push(e);
    else (sum(up) <= sum(down) ? up : down).push(e);
  }
  return [[voice(up), voice(down)], single];
}

// A voice that doesn't fill its bar (L beats) has a value read wrong. Two
// repairs are tried, in this order:
//   1. Triplets (tuplet numbers aren't read): runs of three equal notes of
//      at most a quarter, read as triplets (3 x v -> 2 x v), from the left,
//      as many as it takes to make the bar exactly full.
//   2. One event with a wrong value: halved, doubled, or a dot added or
//      removed. Only taken if exactly one event fits (values read from a
//      music font are trusted and changed only if no other event fits).
// Sets v.repaired when it worked.
// Printed "3"s of triplets: a text item "3" or the SMuFL tuplet digit 3
// above or below the notation staff (not inside it, where fingerings sit
// next to heads, and not on the tab staff), at most 5 spaces away.
function tupletMarks(items, glyphs, notation, tab) {
  const sp = notation.spacing;
  const near = (y) => (y < notation.lines[0] - 0.5 * sp && y > notation.lines[0] - 6 * sp) || (y > notation.lines[4] + 0.5 * sp && y < Math.min(tab.lines[0] - 0.5 * tab.spacing, notation.lines[4] + 6 * sp));
  const marks = [];
  for (const it of items) {
    if (!/^\s*3\s*$/.test(it.str) || it.size > 2.5 * sp) continue;
    const y = it.base - 0.36 * it.size;
    if (near(y)) marks.push({ x: (it.x0 + it.x1) / 2 });
  }
  for (const g of glyphs) if (g.code === 0xe883 && near(g.y)) marks.push({ x: g.x0 + g.w / 2 });
  return marks;
}

function repairVoice(v, L, marks = null) {
  const sum = () => v.reduce((a, e) => a + e.value, 0);
  const diff = sum() - L;
  if (!v.length || Math.abs(diff) < 1e-6) return;
  if (diff > 0) {
    const runs = [];
    for (let i = 0; i + 2 < v.length; ) {
      const x = v[i].value;
      const marked = !marks || marks.some((m) => Math.abs(m.x - v[i + 1].x) < 2 * (v[i + 2].x - v[i].x + 1) / 2);
      if (x <= 1 && v[i + 1].value === x && v[i + 2].value === x && marked) {
        runs.push(i);
        i += 3;
      } else i++;
    }
    let left = diff;
    const pick = [];
    for (const i of runs) {
      if (v[i].value <= left + 1e-6) {
        pick.push(i);
        left -= v[i].value;
      }
      if (Math.abs(left) < 1e-6) break;
    }
    if (pick.length && Math.abs(left) < 1e-6) {
      for (const i of pick) for (let k = 0; k < 3; k++) {
        v[i + k].value *= 2 / 3;
        v[i + k].triplet = true;
      }
      v.sum = sum();
      v.repaired = true;
      return;
    }
  }
  if (repairMode !== 'all') return;
  const exact = (e) => e.rest || (e.heads.length && e.heads.every((h) => h.glyphBeats));
  const fits = (e) => [2, 0.5, 1.5, 2 / 3].map((f) => e.value * f).filter((nv) => Math.abs(diff - (e.value - nv)) < 1e-6);
  for (const pool of [v.filter((e) => !exact(e)), v.filter(exact)]) {
    const cands = pool.filter((e) => fits(e).length);
    if (cands.length === 1) {
      cands[0].value = fits(cands[0])[0];
      v.sum = sum();
      v.repaired = true;
      return;
    }
    if (cands.length > 1) return; // ambiguous: leave it to x alignment
  }
}

function placeNotationBar(b, L, events) {
  const sp = b.tab.notation.spacing;
  // A whole rest alone in its voice fills the bar, whatever the meter.
  for (const s of b.splits) {
    for (const v of s) {
      if (v.length && v.every((e) => e.wholeBar)) {
        for (const e of v) e.value = L / v.length;
        v.sum = L;
      }
    }
  }
  if (repairOn) for (const s of b.splits) for (const v of s) repairVoice(v, L, b.tab.notation.tupletMarks);
  const full = (v) => Math.abs(v.sum - L) < 1e-6;
  // Prefer the split with more complete voices and no overfull one.
  const score = (s) => s.filter(full).length - 2 * s.filter((v) => v.sum > L + 1e-6).length;
  const voices = [...b.splits].sort((a, c) => score(c) - score(a))[0];

  // Time map from complete voices: x -> onset.
  const map = [];
  for (const v of voices.filter(full)) {
    let t = 0;
    for (const e of v) {
      e.onset = t;
      map.push([e.x, t]);
      t += e.value;
    }
  }
  map.push([b.bar.x1, L]);
  map.sort((a, c) => a[0] - c[0]);
  const firstX = Math.min(...voices.flat().map((e) => e.x));
  if (map.length === 1) map.unshift([firstX, 0]); // nothing complete: spread x over the bar
  const timeAt = (x) => {
    const near = map.find(([mx]) => Math.abs(mx - x) <= 0.5 * sp);
    if (near) return near[1];
    let i = map.findIndex(([mx]) => mx > x);
    if (i <= 0) return i === 0 ? 0 : L;
    const [x0, t0] = map[i - 1], [x1, t1] = map[i];
    return Math.round(((t0 + ((x - x0) / (x1 - x0)) * (t1 - t0)) * 4)) / 4; // snap to 16ths
  };
  for (const v of voices.filter((v) => !full(v))) {
    // A voice that doesn't fill its bar exactly often has a simple reason
    // the reading missed:
    //   short: one rest we didn't read (a quarter rest before an off-beat
    //     chord, as in Gymnopédie's left hand): try it at the start of the
    //     voice (with ?voicefix=all, also before any other event or at the end);
    //   overfull: two voices with the same stem direction got merged (a
    //     melody note held over the bar and a chord under it): from some
    //     event on, the rest of the voice ends with the bar (right-aligned).
    // Keep the candidate whose onsets lie closest to where the x positions
    // put the events, if it agrees within half a beat per event on average
    // and keeps the events in order; otherwise place by x alone.
    const gap = L - v.sum;
    if (voiceFix !== 'off' && Math.abs(gap) > 1e-6 && v.length && (voiceFix === 'all' || voiceFix === 'lead' || (voiceFix === 'short') === gap > 0)) {
      const candidates = [];
      if (gap > 0) {
        for (let k = 0; k <= (voiceFix === 'lead' ? 0 : v.length); k++) {
          let t = 0;
          candidates.push(v.map((e, i) => { if (i === k) t += gap; const o = t; t += e.value; return o; }));
        }
      } else {
        for (let k = 1; k < v.length; k++) {
          let t = 0;
          const on = v.map((e, i) => { if (i < k) { const o = t; t += e.value; return o; } return null; });
          let end = L;
          for (let i = v.length - 1; i >= k; i--) { end -= v[i].value; on[i] = end; }
          candidates.push(on);
        }
      }
      let best = null;
      for (const on of candidates) {
        if (on.some((o, i) => o < -1e-6 || o >= L - 1e-6 || (i && o < on[i - 1] - 1e-6))) continue;
        const cost = on.reduce((c, o, i) => c + Math.abs(o - timeAt(v[i].x)), 0);
        if (!best || cost < best.cost) best = { cost, on };
      }
      if (best && best.cost <= 0.5 * v.length) {
        v.forEach((e, i) => (e.onset = best.on[i]));
        v.restPlaced = true;
        // Fret numbers at these x positions without a head of their own
        // (placed below) share these onsets.
        for (const e of v) map.push([e.x, e.onset]);
        map.sort((a, c) => a[0] - c[0]);
        continue;
      }
    }
    let prev = -Infinity;
    for (const e of v) {
      e.onset = Math.max(timeAt(e.x), prev);
      prev = e.onset + e.value;
    }
  }

  const complete = voices.filter(full).length;
  b.status = complete === voices.length ? (voices.some((v) => v.repaired) ? 'repaired' : 'complete') : complete ? 'aligned' : 'estimated';

  // Hand onsets and durations to the tab notes.
  const notesOfHead = new Map();
  for (const n of b.tab.notes) if (n.head) notesOfHead.set(n.head, [...(notesOfHead.get(n.head) || []), n]);
  for (const e of voices.flat()) {
    e.abs = b.start + e.onset;
    e.notesOf = new Map();
    for (const h of e.heads) {
      const notes = notesOfHead.get(h) || [];
      e.notesOf.set(h, notes);
      for (const n of notes) {
        n.onset = e.abs;
        n.duration = e.value;
      }
    }
    events.push(e);
  }
  // Fret numbers without a head in this bar (should be rare): by x position.
  const loose = b.tab.notes.filter((n) => n.x > b.bar.x0 && n.x < b.bar.x1 && n.onset === undefined);
  if (loose.length) placeByX(loose, b, L, timeAt);
}

function placeTabOnlyBar(b, L) {
  b.status = 'tab-only';
  const notes = b.tab.notes.filter((n) => n.x > b.bar.x0 && n.x < b.bar.x1);
  if (!notes.length) return;
  const firstX = Math.min(...notes.map((n) => n.x));
  const timeAt = (x) => Math.round(((x - firstX) / (b.bar.x1 - firstX)) * L * 4) / 4;
  placeByX(notes, b, L, timeAt);
}

// Onsets from x; each note lasts until the next onset (or the bar end).
function placeByX(notes, b, L, timeAt) {
  const onsets = [...new Set(notes.map((n) => timeAt(n.x)))].sort((a, c) => a - c);
  for (const n of notes) {
    const t = timeAt(n.x);
    const next = onsets.find((o) => o > t) ?? L;
    n.onset = b.start + t;
    n.duration = next - t;
  }
}

// ---------------------------------------------------------------------------
// MIDI export
//
// A standard MIDI file (format 0, one track): tempo, time signature, an
// acoustic guitar program and one note on / note off pair per played note, in
// playing order (repeats played out). Times are in beats (quarter notes).

const MIDI_TICKS = 480; // per quarter note

function writeMidi(score, { bpm = 100, program = 25 } = {}) {
  const events = []; // [tick, order, bytes]; note offs sort before note ons at the same tick
  const notes = score.performance.filter((n) => n.duration > 0);
  for (const n of notes) {
    const on = Math.round(n.onset * MIDI_TICKS);
    const off = Math.round((n.onset + n.duration) * MIDI_TICKS);
    events.push([on, 1, [0x90, n.midi, 80]]);
    events.push([off, 0, [0x80, n.midi, 0]]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const beats = score.beatsPerBar || 4;
  const header = [
    [0, 0, [0xff, 0x51, 3, ...int(Math.round(60e6 / bpm), 3)]], // tempo
    [0, 0, [0xff, 0x58, 4, beats, 2, 24, 8]], // time signature beats/4
    [0, 0, [0xc0, program]],
  ];
  const track = [];
  let last = 0;
  for (const [tick, , bytes] of [...header, ...events]) {
    track.push(...vlq(tick - last), ...bytes);
    last = tick;
  }
  track.push(0, 0xff, 0x2f, 0); // end of track

  return new Uint8Array([
    ...ascii('MThd'), ...int(6, 4), ...int(0, 2), ...int(1, 2), ...int(MIDI_TICKS, 2),
    ...ascii('MTrk'), ...int(track.length, 4), ...track,
  ]);

  function int(v, bytes) {
    return Array.from({ length: bytes }, (_, i) => (v >> (8 * (bytes - 1 - i))) & 0xff);
  }
  function vlq(v) {
    const out = [v & 0x7f];
    while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
    return out;
  }
  function ascii(s) {
    return [...s].map((c) => c.charCodeAt(0));
  }
}

// ---------------------------------------------------------------------------
// Playback: play the PDF like a tab
//
// The played notes (score.performance, repeats played out) are scheduled on
// the Web Audio clock a little ahead of time. Each frame, the current beat
// is turned into a position on the page: the bar being played (score.timeline)
// and an x between the onsets of its notes. A caret marks that position, the
// sounding fret numbers and note heads light up, and when playback moves to
// a new row the page scrolls so that row sits near the top of the window,
// with the rows that follow below it. Clicking a bar starts from there.

const player = createPlayer();

function createPlayer() {
  const ui = {
    controls: document.getElementById('controls'),
    play: document.getElementById('play'),
    tempo: document.getElementById('tempo'),
    analysis: document.getElementById('analysis'),
    along: document.getElementById('playalong'),
    status: document.getElementById('listen-status'),
  };
  if (!ui.controls) return null; // e.g. validate.html: analysis only

  const LOOKAHEAD = 0.15; // seconds of notes scheduled ahead
  let score = null;
  let audio = null, out = null;
  const buffers = new Map(); // midi -> plucked-string sample
  let playing = false, startBeat = 0, startTime = 0, next = 0, pos = 0;
  let sources = new Set(), timer = 0, frame = 0;
  let seg = 0, row = null;
  const caret = document.createElement('div');
  caret.className = 'play-caret';
  const lit = new Map(); // performance entry -> highlight elements

  const bpm = () => Math.min(300, Math.max(20, Number(ui.tempo.value) || 100));
  const beatNow = () => (playing ? startBeat + ((audio.currentTime - startTime) * bpm()) / 60 : pos);
  const timeOf = (beat) => startTime + ((beat - startBeat) * 60) / bpm();

  function load(s) {
    stop();
    score = s;
    ui.controls.hidden = !s.performance.length;
  }

  function ensureAudio() {
    if (!audio) {
      // 44.1 kHz whatever the device's rate (the browser resamples): the onset
      // net was trained on frames of 512 samples at 44.1 kHz.
      audio = new AudioContext({ sampleRate: 44100 });
      const comp = audio.createDynamicsCompressor();
      out = audio.createGain();
      out.gain.value = 0.8;
      out.connect(comp).connect(audio.destination);
    }
    audio.resume();
  }

  function start(fromBeat) {
    stopAlong();
    ensureAudio();
    playing = true;
    startBeat = fromBeat;
    startTime = audio.currentTime + 0.05;
    next = score.performance.findIndex((n) => n.onset >= fromBeat - 1e-6);
    if (next < 0) next = score.performance.length;
    schedule();
    timer = setInterval(schedule, 25);
    const tick = () => {
      draw(beatNow());
      frame = requestAnimationFrame(tick);
    };
    tick();
    ui.play.textContent = '❚❚ Pause';
  }

  function halt() {
    playing = false;
    clearInterval(timer);
    cancelAnimationFrame(frame);
    for (const s of sources) s.stop();
    sources.clear();
    ui.play.textContent = '▶ Play';
  }

  function pause() {
    pos = beatNow();
    halt();
  }

  function stop() {
    halt();
    stopAlong();
    pos = 0;
    seg = 0;
    row = null;
    caret.remove();
    for (const els of lit.values()) els.forEach((e) => e.remove());
    lit.clear();
  }

  function seek(beat) {
    if (playing) {
      halt();
      start(beat);
    } else {
      pos = beat;
      draw(beat);
    }
  }

  function schedule() {
    const perf = score.performance;
    while (next < perf.length && timeOf(perf[next].onset) < audio.currentTime + LOOKAHEAD) {
      const n = perf[next++];
      pluck(n.midi, Math.max(timeOf(n.onset), audio.currentTime), (n.duration * 60) / bpm());
    }
    if (beatNow() > score.playedBeats + 0.5) stop(); // the end
  }

  // A plucked string (Karplus-Strong): a burst of noise fed through a delay
  // line one period long, averaged and damped on every pass.
  function sample(midi) {
    if (buffers.has(midi)) return buffers.get(midi);
    const sr = audio.sampleRate;
    const period = Math.max(2, Math.round(sr / (440 * 2 ** ((midi - 69) / 12))));
    const buf = audio.createBuffer(1, Math.floor(sr * 3), sr);
    const y = buf.getChannelData(0);
    for (let i = 0; i < period; i++) y[i] = Math.random() * 2 - 1;
    for (let i = 1; i < period; i++) y[i] = 0.5 * (y[i] + y[i - 1]); // a softer attack
    for (let i = period; i < y.length; i++) y[i] = 0.996 * 0.5 * (y[i - period] + y[i - period + 1]);
    buffers.set(midi, buf);
    return buf;
  }

  function pluck(midi, when, seconds) {
    const src = audio.createBufferSource();
    src.buffer = sample(midi);
    const gain = audio.createGain();
    const end = when + Math.max(seconds, 0.12);
    gain.gain.setValueAtTime(0.3, when);
    gain.gain.setValueAtTime(0.3, end);
    gain.gain.linearRampToValueAtTime(0, end + 0.08);
    src.connect(gain).connect(out);
    src.start(when);
    src.stop(end + 0.1);
    sources.add(src);
    src.onended = () => sources.delete(src);
  }

  // Page position of the caret and highlights, in page pixels -> CSS percent.
  const place = (el, page, x0, y0, x1, y1) => {
    el.style.left = `${(x0 / page.w) * 100}%`;
    el.style.top = `${(y0 / page.h) * 100}%`;
    el.style.width = x1 === undefined ? '' : `${((x1 - x0) / page.w) * 100}%`;
    el.style.height = `${((y1 - y0) / page.h) * 100}%`;
    if (el.parentNode !== page.pageEl) page.pageEl.appendChild(el);
  };
  const rowTop = (tab) => (tab.notation ? tab.notation.lines[0] - 2 * tab.notation.spacing : tab.lines[0] - tab.spacing);
  const rowBottom = (tab) => tab.lines[tab.lines.length - 1] + tab.spacing;

  function draw(beat) {
    const tl = score.timeline;
    while (seg > 0 && tl[seg].start > beat) seg--;
    while (seg < tl.length - 1 && tl[seg].start + tl[seg].length <= beat) seg++;
    const e = tl[seg];
    if (!e) return;

    // Caret: between the onsets of the bar's notes.
    const local = Math.min(Math.max(beat - e.start, 0), e.length);
    const p = e.points;
    let k = 1;
    while (k < p.length - 1 && p[k][0] <= local) k++;
    const [t0, xa] = p[k - 1], [t1, xb] = p[k];
    const x = xa + ((local - t0) / Math.max(t1 - t0, 1e-6)) * (xb - xa);
    const page = score.pages[e.tab.page];
    place(caret, page, x, rowTop(e.tab), undefined, rowBottom(e.tab));

    // Highlights: the notes sounding now (at least a short flash each).
    const perf = score.performance;
    const now = new Set();
    let i = perf.length;
    let lo = 0, hi = perf.length; // first entry with onset > beat
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (perf[m].onset > beat) hi = m;
      else lo = m + 1;
    }
    for (i = lo - 1; i >= 0 && perf[i].onset > beat - 16; i--) {
      if (beat < perf[i].onset + Math.max(perf[i].duration, 0.25)) now.add(perf[i]);
    }
    for (const [n, els] of lit) {
      if (!now.has(n)) {
        els.forEach((el) => el.remove());
        lit.delete(n);
      }
    }
    for (const n of now) {
      if (lit.has(n)) continue;
      const pg = score.pages[n.tab.page];
      const els = [];
      const pad = 0.25 * n.tab.spacing;
      const fret = document.createElement('div');
      fret.className = 'play-note';
      place(fret, pg, n.note.box.x0 - pad, n.note.box.y0 - pad, n.note.box.x1 + pad, n.note.box.y1 + pad);
      els.push(fret);
      if (n.note.head) {
        const head = document.createElement('div');
        head.className = 'play-note';
        const h = n.note.head;
        place(head, pg, h.x0 - pad, h.y0 - pad, h.x1 + pad, h.y1 + pad);
        els.push(head);
      }
      lit.set(n, els);
    }

    // Follow along: a new row scrolls to just below the (sticky) header.
    if (e.tab !== row) {
      row = e.tab;
      const r = page.pageEl.getBoundingClientRect();
      const y = window.scrollY + r.top + (rowTop(e.tab) / page.h) * r.height;
      const header = document.querySelector('header')?.offsetHeight || 0;
      window.scrollTo({ top: Math.max(0, y - header - 16), behavior: playing || along ? 'smooth' : 'auto' });
    }
  }

  // Play-along: listen to the player (microphone) and follow the score.
  // For trying it out without a guitar, ?listen=<audio file URL> plays that
  // file and listens to it instead. review: { url, beatAt(t), onClick(beat,
  // t), status(t, beat) } plays a recording with the caret where beatAt says
  // (no follower; the clock is the recording's, so it can be paused and
  // sought), and hands clicks on the page to onClick (ml/review.js).
  let along = null; // { stream, nodes, follower, ... } while listening
  const TAP = `class Tap extends AudioWorkletProcessor {
    process(inputs) {
      const ch = inputs[0];
      if (ch && ch.length) {
        const mono = new Float32Array(ch[0].length);
        for (const c of ch) for (let i = 0; i < mono.length; i++) mono[i] += c[i] / ch.length;
        this.port.postMessage(mono, [mono.buffer]);
      }
      return true;
    }
  }
  registerProcessor('tap', Tap);`;
  let tapLoaded = false;

  async function startAlong(review = null) {
    halt();
    ensureAudio();
    const testFile = review ? review.url : new URLSearchParams(location.search).get('listen');
    ui.along.textContent = '■ Stop';
    ui.status.textContent = testFile ? 'Listening to the test file…' : 'Allow the microphone…';
    const session = { nodes: [], review };
    along = session;
    // The onset net (default; ?onsets=flux for the spectral-flux detector):
    // loaded while the microphone is asked for; without it, flux.
    const netReady = review || new URLSearchParams(location.search).get('onsets') === 'flux'
      ? Promise.resolve(false)
      : loadOnsetNet().then(() => true, (e) => (console.warn('onset net not loaded, using flux:', e), false));
    try {
      if (!tapLoaded) {
        await audio.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })));
        tapLoaded = true;
      }
      let source;
      if (testFile) {
        const el = new Audio(testFile);
        session.element = el;
        source = audio.createMediaElementSource(el);
        source.connect(audio.destination); // hear it too
      } else {
        session.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
        source = audio.createMediaStreamSource(session.stream);
      }
      if (along !== session) return stopSession(session); // stopped meanwhile
      const tap = new AudioWorkletNode(audio, 'tap');
      const mute = audio.createGain();
      mute.gain.value = 0; // the worklet must reach the output to run
      source.connect(tap).connect(mute).connect(audio.destination);
      session.nodes.push(source, tap, mute);

      const analyzer = createAnalyzer(audio.sampleRate);
      const useNet = await netReady;
      if (along !== session) return stopSession(session);
      const follower = review
        ? { onFrame() {}, beatAt: review.beatAt, state: { started: true, done: false, spb: 0.6, onsets: [], idx: -1, anchorTime: 0, shift: 0 } }
        : createFollower(playAlongEvents(score), { bpm: bpm(), beatsPerBar: score.beatsPerBar || 4, net: useNet });
      session.follower = follower;
      let samples = 0, wall = performance.now();
      // Diagnostics: keep the raw input (so a take can be replayed offline
      // with followOffline) and log what the follower hears and matches.
      const events = playAlongEvents(score);
      session.chunks = [];
      lastTake = { chunks: session.chunks, sampleRate: audio.sampleRate };
      let nOnsets = 0, lastIdx = -1;
      const name = (m) => 'C C#D D#E F F#G G#A A#B '.substr((m % 12) * 2, 2).trim() + (Math.floor(m / 12) - 1);
      const hear = (f) => {
        if (along !== session) return;
        {
          follower.onFrame(f);
          const st = follower.state;
          for (; nOnsets < st.onsets.length; nOnsets++) {
            const o = st.onsets[nOnsets];
            console.log(`[along] onset t=${o.t.toFixed(2)}s flux=${o.flux?.toFixed?.(0)}`);
          }
          if (st.idx !== lastIdx && st.idx >= 0) {
            lastIdx = st.idx;
            const ev = events[st.idx];
            console.log(`[along] at event ${st.idx} (beat ${ev.beat}, ${ev.midis.map(name).join('/')}) since t=${st.anchorTime.toFixed(2)}s, shift ${st.shift}, ♩≈${Math.round(60 / st.spb)}`);
          }
        }
      };
      // With the net, frames reach the follower once the net has seen them
      // (a few frames later); without it, right away.
      const feed = useNet ? createOnsetStream(hear) : { push: hear };
      session.feed = feed;
      tap.port.onmessage = (e) => {
        session.chunks.push(e.data);
        samples += e.data.length;
        wall = performance.now();
        for (const f of analyzer.push(e.data)) feed.push(f);
      };
      // Caret: where the follower thinks the player is (it glides by itself).
      let shown = 0;
      seg = 0;
      row = null;
      const tick = () => {
        const t = review ? session.element.currentTime : samples / audio.sampleRate + (performance.now() - wall) / 1000;
        shown = follower.beatAt(t);
        pos = shown;
        draw(shown);
        const st = follower.state;
        ui.status.textContent = review
          ? review.status(t, shown)
          : !st.started
          ? 'Listening — start playing…'
          : st.done
            ? 'Done.'
            : `Following ♩ ≈ ${Math.round(60 / st.spb)}${useNet ? '' : ' (flux)'}`;
        if (st.done && shown >= score.playedBeats - 0.01) return stopAlong(false);
        session.frame = requestAnimationFrame(tick);
      };
      draw(0);
      tick();
      if (session.element) await session.element.play();
    } catch (err) {
      console.error(err);
      stopAlong();
      ui.status.textContent = `Microphone not available (${err.message})`;
    }
  }

  function stopSession(s) {
    cancelAnimationFrame(s.frame);
    s.element?.pause();
    s.stream?.getTracks().forEach((t) => t.stop());
    for (const n of s.nodes) n.disconnect();
  }

  function stopAlong(clearStatus = true) {
    if (!along) return;
    stopSession(along);
    along = null;
    ui.along.textContent = '🎸 ▶ Play along';
    if (clearStatus) ui.status.textContent = '';
  }

  // Controls.
  ui.along.addEventListener('click', () => (along ? stopAlong() : startAlong()));
  ui.play.addEventListener('click', () => (playing ? pause() : start(pos)));
  ui.tempo.addEventListener('change', () => playing && seek(beatNow()));
  ui.analysis.addEventListener('change', () => pagesEl.classList.toggle('show-analysis', ui.analysis.checked));
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || !score || e.target.closest('input, button, textarea')) return;
    e.preventDefault();
    playing ? pause() : start(pos);
  });
  // Click a bar to play from there (from the clicked spot within the bar).
  pagesEl.addEventListener('click', (e) => {
    const pageEl = e.target.closest('.page');
    if (!score || !pageEl || (along && !along.review)) return; // play-along always follows from the start
    const pageNo = score.pages.findIndex((p) => p.pageEl === pageEl);
    const page = score.pages[pageNo];
    const r = pageEl.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * page.w, y = ((e.clientY - r.top) / r.height) * page.h;
    const tab = score.tabs.find((t) => t.page === pageNo && y >= rowTop(t) && y <= rowBottom(t));
    const entry = tab && score.timeline.find((t) => t.tab === tab && x >= t.bar.x0 && x <= t.bar.x1);
    if (!entry) return;
    const p = entry.points;
    let k = 1;
    while (k < p.length - 1 && p[k][1] <= x) k++;
    const local = p[k - 1][0] + ((x - p[k - 1][1]) / Math.max(p[k][1] - p[k - 1][1], 1e-6)) * (p[k][0] - p[k - 1][0]);
    if (along) return along.review.onClick(entry.start + local, along.element.currentTime);
    // Start on the note at or just before the click.
    const onsets = p.map((q) => q[0]).filter((t) => t <= local + 1e-6);
    seg = score.timeline.indexOf(entry);
    row = entry.tab; // the clicked row is in view already; don't jump
    seek(entry.start + (onsets.length ? onsets[onsets.length - 1] : 0));
  });

  return {
    load,
    stop,
    // For testing: the follower's state and the caret position while listening.
    alongInfo: () => along && { caretBeat: pos, fileTime: along.element?.currentTime, state: along.follower?.state, net: along.feed?.stats },
    // Review a recording (ml/review.js); resolves to the session ({ element }) or null.
    review: (opts) => startAlong(opts).then(() => along),
  };
}

// ---------------------------------------------------------------------------
// Play-along, part 1: listening
//
// Audio comes in as blocks of samples (microphone or a test file). Every HOP
// samples (11.6 ms at 44.1 kHz) a 4096-sample window goes through an FFT:
//   - flux: how much the spectrum rose since the last frame (in log
//     magnitude) — note onsets show up as sharp peaks;
//   - salience: for every MIDI pitch, how strongly it sounds, summing the
//     first harmonics (a single FFT bin can't tell A2 from B♭2, but their
//     overtones are far enough apart);
//   - rms: loudness, to tell playing from silence.

const LISTEN_N = 4096, LISTEN_HOP = 512;
const FB_LO = 38, FB_N = 124; // onset-net bands: MIDI 38 up, two per semitone

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

function createAnalyzer(sampleRate) {
  const N = LISTEN_N, HOP = LISTEN_HOP;
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const ring = new Float32Array(N); // circular; `pos` is where the next sample goes
  let pos = 0, fresh = 0, total = 0;
  let prevLog = null;
  const re = new Float64Array(N), im = new Float64Array(N);
  // FFT bin -> MIDI pitch (nearest semitone), for bins from 60 Hz to 5 kHz.
  const binMidi = new Int16Array(N / 2).fill(-1);
  const lo = Math.ceil((60 * N) / sampleRate), hi = Math.floor((5000 * N) / sampleRate);
  for (let k = lo; k <= hi; k++) binMidi[k] = Math.round(69 + 12 * Math.log2((k * sampleRate) / N / 440));
  const HARM = [0, 12, 19, 24, 28, 31]; // semitones to harmonics 1..6
  const frames = [];
  // Bands for the onset net (ml/onset_features.py computes the same): FB_N
  // bands, two per semitone from MIDI 38, each a triangle in cents over the
  // FFT bins (at least as wide as the bins are there), normalized to sum 1.
  const fbBands = [];
  for (let b = 0; b < FB_N; b++) {
    const fc = 440 * 2 ** ((FB_LO + b / 2 - 69) / 12);
    const ks = [], ws = [];
    for (let k = lo; k <= hi; k++) {
      const f = (k * sampleRate) / N;
      const d = Math.abs(1200 * Math.log2(f / fc));
      const width = Math.max(50, 1200 * Math.log2((f + sampleRate / N) / f));
      if (d < width) {
        ks.push(k);
        ws.push(1 - d / width);
      }
    }
    const sum = ws.reduce((x, y) => x + y, 0) || 1;
    fbBands.push({ ks, ws: ws.map((w) => w / sum) });
  }

  function frame() {
    for (let i = 0; i < N; i++) {
      re[i] = ring[(pos + i) % N] * win[i]; // oldest sample first
      im[i] = 0;
    }
    let energy = 0;
    for (let i = N - HOP; i < N; i++) energy += ring[(pos + i) % N] ** 2;
    fft(re, im);
    const log = new Float32Array(N / 2);
    const semis = new Float32Array(128);
    const mags = new Float64Array(hi + 1);
    let flux = 0;
    for (let k = lo; k <= hi; k++) {
      const mag = Math.hypot(re[k], im[k]);
      mags[k] = mag;
      log[k] = Math.log1p(100 * mag);
      if (prevLog) flux += Math.max(0, log[k] - prevLog[k]);
      const m = binMidi[k];
      if (m >= 0 && m < 128 && mag > semis[m]) semis[m] = mag;
    }
    prevLog = log;
    const sal = new Float32Array(128);
    for (let m = 28; m < 100; m++) {
      let s = 0;
      for (let h = 0; h < HARM.length; h++) if (m + HARM[h] < 128) s += semis[m + HARM[h]] * 0.8 ** h;
      sal[m] = s;
    }
    const fb = new Float32Array(FB_N);
    for (let b = 0; b < FB_N; b++) {
      const { ks, ws } = fbBands[b];
      let v = 0;
      for (let i = 0; i < ks.length; i++) v += ws[i] * mags[ks[i]];
      fb[b] = Math.log1p(100 * v);
    }
    // Frame time: the center of the window.
    frames.push({ t: (total - N / 2) / sampleRate, flux, rms: Math.sqrt(energy / HOP), sal, fb });
  }

  // Feed samples; returns the frames completed by them.
  function push(samples) {
    frames.length = 0;
    for (let i = 0; i < samples.length; i++) {
      ring[pos] = samples[i];
      pos = (pos + 1) % N;
      total++;
      if (++fresh === HOP) {
        fresh = 0;
        frame(); // from the start: the window is padded with silence, so a note at t = 0 still shows as an onset
      }
    }
    return frames.slice();
  }
  return { push };
}

// ---------------------------------------------------------------------------
// Play-along, part 2: following the score
//
// The piece is a list of events (notes starting together), with beat
// positions in playing order. The follower aligns the onsets heard so far
// with the events, like a diff of two sequences, updated with every onset
// (dynamic programming, one row per onset):
//   match  — an onset is an event: scores how much of the event's notes
//            just started sounding (octave slips count half), minus a
//            constant, so only good pitch matches pay off;
//   extra  — an onset that is no event (an embellishment, a double onset,
//            a slip, noise): a small cost; free before the piece starts;
//   missed — an event without an onset (a note left out): a bigger cost.
// The player's position is the event the best alignment ends on. Because the
// whole history counts, one wrong or extra note can't throw it off, and after
// a stretch of confusion the music itself pulls it back. Timing plays only a
// small part in the alignment (a player may slow down, rush, or wait): a
// match that would mean playing far faster than the tempo pays extra, and so
// does one that would mean dragging far behind it while still playing (see
// rush()). The tempo is the slope through the last matched (time, beat)
// pairs of the best alignment. Between onsets the caret runs on at that tempo; when nothing is
// heard any more it stops at the next expected note.
//
// The guitar may sound lower or higher than written (E♭ tuning, D tuning, a
// capo): the alignment runs for every shift, and the best one wins (0 by a
// small margin).
//
// Returns { onFrame(frame), beatAt(time), state }.

function playAlongEvents(score) {
  const events = [];
  for (const n of score.performance) {
    const last = events[events.length - 1];
    if (last && Math.abs(last.beat - n.onset) < 1e-6) {
      if (!last.midis.includes(n.midi)) last.midis.push(n.midi);
    } else events.push({ beat: n.onset, midis: [n.midi] });
  }
  return events;
}

function createFollower(events, { bpm = 100, beatsPerBar = 4, tune = {}, net = false } = {}) {
  const bpb = beatsPerBar;
  const st = {
    idx: -1, // the event the player is at
    anchorTime: 0, anchorBeat: 0, // its (time, beat)
    spb: 60 / bpm, // seconds per beat
    started: false, done: false,
    matches: [], // the best alignment: [{ t, beat, event, score }]
    onsets: [], // all detected onsets (for testing)
    lastSound: -Infinity,
    shift: 0, // semitones the guitar sounds above the score
  };
  const hist = []; // recent frames
  const fluxHist = [];
  let lastOnset = -Infinity, frameNo = 0, silentRun = 3; // frames of silence so far (the start counts as silent)
  const pending = []; // onsets waiting for their pitch to settle
  const GATE = 0.004; // rms below this counts as silence
  const MATCH = 0.45, EXTRA = 0.15, MISSED = 0.35;
  const SHIFTS = [-3, -2, -1, 0, 1, 2, 3, 4, 5];
  const SHIFT0_BONUS = 0.5;

  // How well each pitch fits what was heard at an onset, 0..1: mostly new
  // sound, a little credit for a note already ringing (a repeated note
  // restruck may not stand out much), octave slips count half.
  function pitchFit(newSal, sal) {
    let max = 1e-9, maxNew = 1e-9;
    for (let m = 28; m < 100; m++) {
      max = Math.max(max, sal[m]);
      maxNew = Math.max(maxNew, newSal[m]);
    }
    const v = (k) => (k >= 0 && k < 128 ? Math.max(newSal[k] / maxNew, (0.35 * sal[k]) / max) : 0);
    return Float32Array.from({ length: 128 }, (_, m) => Math.min(1, Math.max(v(m), 0.5 * v(m - 12), 0.5 * v(m + 12)) * 1.5));
  }
  // With the onset net (net: frames carry f.net = { on, fr, g }): its
  // probabilities are the evidence as they are, a note just started (on) or
  // still sounding (fr, a little credit), octave slips half.
  function netFit(newOn, fr) {
    const v = (k) => (k >= 0 && k < 128 ? Math.max(newOn[k], 0.35 * fr[k]) : 0);
    return Float32Array.from({ length: 128 }, (_, m) => Math.min(1, Math.max(v(m), 0.5 * v(m - 12), 0.5 * v(m + 12))));
  }
  const pitchMatch = (fit, midis, shift) => {
    let sum = 0;
    for (const m of midis) sum += fit[m + shift] || 0;
    return sum / midis.length;
  };

  // One alignment per shift. score[j]: the best alignment of the onsets so
  // far that ends with event j - 1 matched or passed (j = 0: before the
  // piece). last[j]: the latest match on it, as a linked list
  // { t, beat, event, score, prev, n }.
  const M = events.length;
  const rows = SHIFTS.map((shift) => {
    const score = new Float64Array(M + 1), last = new Array(M + 1).fill(null);
    for (let j = 1; j <= M; j++) score[j] = -MISSED * j;
    return { shift, score, last };
  });

  // Pitches alone can't tell apart passages that repeat with small changes
  // (Gymnopédie: bars 12-15 are bars 4-7), and skipping ahead through them
  // can score a little better than staying. Timing can tell: a match that
  // means the player got from the previous match to this one much faster
  // than their tempo (over 2.2x, e.g. a 3-beat chord left after 0.3 s) pays
  // for every beat they would have rushed. Slower is free: players pause and
  // hesitate. (tune: overrides for test/take_bench.js sweeps.)
  //
  // The other way round: in passages that repeat with small changes, the
  // cheapest explanation can be that every note heard is the very next one in
  // the score — but players' notes don't all show up as onsets (ties,
  // slurs, pull-offs, notes ringing on), so that alignment falls further and
  // further behind a player who keeps going (a take at ♩150 was followed at
  // ♩65). A match that means the player went much slower than their tempo
  // (over SLOW x) while still playing (the gap is short, PAUSE s at most:
  // a real pause is free) pays for every beat they would have dragged.
  // Measured over the last WINDOW s of the alignment (one step is too short
  // to tell an eighth from a quarter), as long as the player kept playing
  // (no gap over PAUSE s between those matches: a real pause is free).
  // With the onset net the evidence is good enough to let the alignment move
  // on: no drag penalty (it kept the follower stuck behind after a wrong early
  // tempo, e.g. a pickup extracted a bar too long), and see AHEAD below.
  const { FAST = 2.2, SLACK = 0.15, RUSH = 2, SLOW = 1.5, PAUSE = 1.2, WINDOW = 2, DRAG = net ? 0 : 1 } = tune;
  function rush(prev, t, beat) {
    if (!prev) return 0;
    const dt = t - prev.t, db = beat - prev.beat;
    const minDt = (db * st.spb) / FAST - SLACK;
    if (dt < minDt) return (RUSH * (minDt - dt)) / st.spb;
    if (!DRAG || dt > PAUSE) return 0;
    let back = prev;
    for (let k = 0; k < 12 && back.prev && t - back.t < WINDOW && back.t - back.prev.t <= PAUSE; k++) back = back.prev;
    const span = t - back.t;
    if (span < 0.6 * WINDOW) return 0;
    const maxSpan = (beat - back.beat) * st.spb * SLOW + SLACK;
    return span > maxSpan ? (DRAG * (span - maxSpan)) / st.spb : 0;
  }

  function step(row, o, fit) {
    const { score, last, shift } = row;
    const prevScore = Float64Array.from(score), prevLast = last.slice();
    score[0] = prevScore[0]; // before the piece, onsets are free
    for (let j = 1; j <= M; j++) {
      const p = pitchMatch(fit, events[j - 1].midis, shift);
      let best = prevScore[j] - EXTRA, from = prevLast[j];
      const prev = prevLast[j - 1];
      const viaMatch = prevScore[j - 1] + p - MATCH - rush(prev, o.t, events[j - 1].beat);
      if (viaMatch > best) {
        best = viaMatch;
        from = { t: o.t, beat: events[j - 1].beat, event: j - 1, score: p, prev, n: (prev?.n || 0) + 1 };
      }
      const viaMiss = score[j - 1] - MISSED;
      if (viaMiss > best) { best = viaMiss; from = last[j - 1]; }
      score[j] = best;
      last[j] = from;
    }
  }

  // Tempo: measured as the median of the slopes between pairs of the last
  // matches (a wrong match or two barely moves it). It starts at the tempo
  // the player set. During a warm-up of WARM_BARS bars (counted from the
  // first match) it follows the measurement freely, within 0.5x..2x of the
  // set tempo, so the follower can find the real tempo and the starting
  // point. After that it is held steady: it may change by at most ±BAR_STEP
  // (5%) per bar of progress, however the measurement swings — the player
  // keeps going at about the same tempo, and a stretch of doubtful matches
  // (repeated patterns, notes without a clear onset) can't stall it.
  const spb0 = st.spb;
  const { WARM_BARS = 8, BAR_STEP = 0.05 } = tune;
  st.firstBeat = null; // beat of the first match of the current alignment
  st.tempoBeat = null; // beat at the last tempo update
  // Position choice (decide): cost per beat of ending behind the current
  // position, and per beat beyond AHEAD_FREE past where the tempo puts the
  // player. Caret (beatAt): catch-up speed (x tempo) grows by CATCH per beat
  // behind, up to CATCH_MAX; ahead by WAIT beats it stops; it goes back only
  // after being over BACK_AFTER_BEATS ahead for BACK_AFTER_S seconds.
  const {
    BACK = 0.3, AHEAD = net ? 0.02 : 0.2, AHEAD_FREE = 2, // (net: jumping ahead is cheap)
    CATCH = 2, CATCH_MAX = 3, WAIT = 0.5, BACK_AFTER_BEATS = 2, BACK_AFTER_S = 1.5,
  } = tune;
  function tempoOf(node) {
    const pts = [];
    for (let k = node; k && pts.length < 12; k = k.prev) pts.push(k);
    if (pts.length < 4) return null;
    const slopes = [];
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const db = pts[i].beat - pts[j].beat;
        if (db >= 0.5) slopes.push((pts[i].t - pts[j].t) / db);
      }
    }
    if (!slopes.length) return null;
    slopes.sort((a, b) => a - b);
    return slopes[slopes.length >> 1];
  }

  const warm = (beat) => st.firstBeat === null || beat - st.firstBeat < WARM_BARS * bpb;
  function updateTempo(node, measured) {
    if (!measured) return;
    if (warm(node.beat)) {
      st.spb = Math.min(2 * spb0, Math.max(spb0 / 2, measured));
    } else {
      const bars = Math.max(0, (node.beat - (st.tempoBeat ?? node.beat)) / bpb);
      const f = (1 + BAR_STEP) ** bars;
      st.spb = Math.min(st.spb * f, Math.max(st.spb / f, measured));
    }
    if (st.tempoBeat === null || node.beat > st.tempoBeat) st.tempoBeat = node.beat;
  }

  function decide(onset, newSal, sal) {
    if (onset.t < 0.25) return; // opening the microphone can pop
    let bestRow = null, bestJ = 0, bestVal = -Infinity;
    const fit = net ? netFit(newSal, sal) : pitchFit(newSal, sal);
    // Players move forward, steadily. Once following, an alignment that ends
    // behind the current position, or far beyond where the tempo says the
    // player can be by now, has to win by a margin that grows with the
    // distance; otherwise the position stays where it is.
    const expected = st.started ? targetAt(onset.t) : 0;
    const moveCost = (beat) =>
      !st.started ? 0
      : beat < st.anchorBeat ? BACK * (st.anchorBeat - beat)
      : beat > expected + AHEAD_FREE ? AHEAD * (beat - expected - AHEAD_FREE)
      : 0;
    for (const row of rows) {
      step(row, onset, fit);
      const bonus = row.shift === 0 ? SHIFT0_BONUS : 0;
      for (let j = 0; j <= M; j++) {
        const v = row.score[j] + bonus - (row.last[j] ? moveCost(row.last[j].beat) : 0);
        if (v > bestVal) { bestVal = v; bestRow = row; bestJ = j; }
      }
    }
    const node = bestRow.last[bestJ];
    st.shift = bestRow.shift;
    // Started once the best alignment has matched a few events (one onset
    // could be anything).
    if (!node || node.n < 2) return;
    st.started = true;
    if (node.t === onset.t || node.event !== st.idx) {
      st.idx = node.event;
      st.anchorTime = node.t;
      st.anchorBeat = node.beat;
    }
    const chain = [];
    for (let k = node; k; k = k.prev) chain.push({ t: k.t, beat: k.beat, event: k.event, score: k.score });
    st.matches = chain.reverse();
    st.firstBeat = st.matches[0].beat;
    updateTempo(node, tempoOf(node));
    if (st.idx === M - 1) st.done = true;
  }

  // Onsets from the net: a peak of g over NET_THR (50 ms apart at least),
  // judged NET_WAIT frames later: the pitches that started around it (on, the
  // largest over the frame before to the frame after) and that sound (fr, two
  // frames on).
  const { NET_THR = 0.5, NET_WAIT = 3 } = tune;
  function netFrame(f) {
    frameNo++;
    hist.push(f);
    if (hist.length > 32) hist.shift();
    if (f.rms > GATE) st.lastSound = f.t;
    if (hist.length >= 3) {
      const [a, b, c] = hist.slice(-3);
      if (b.net.g > NET_THR && b.net.g >= a.net.g && b.net.g > c.net.g && b.t - lastOnset > 0.05) {
        lastOnset = b.t;
        const o = { t: b.t, frame: frameNo - 1, flux: b.net.g };
        st.onsets.push(o);
        pending.push(o);
      }
    }
    while (pending.length && frameNo - pending[0].frame >= NET_WAIT) {
      const o = pending.shift();
      const i = hist.findIndex((h) => h.t >= o.t);
      if (i < 0) continue;
      const newOn = new Float32Array(128), fr = new Float32Array(128);
      for (let j = Math.max(0, i - 1); j <= Math.min(hist.length - 1, i + 1); j++) {
        for (let p = 0; p < ONSET_P_N; p++) newOn[ONSET_P_LO + p] = Math.max(newOn[ONSET_P_LO + p], hist[j].net.on[p]);
      }
      const later = hist[Math.min(hist.length - 1, i + 2)];
      for (let p = 0; p < ONSET_P_N; p++) fr[ONSET_P_LO + p] = later.net.fr[p];
      o.newSal = newOn; o.sal = fr; // (kept for offline analysis)
      if (!st.done) decide(o, newOn, fr);
    }
  }

  function onFrame(f) {
    if (net) return netFrame(f);
    frameNo++;
    hist.push(f);
    if (hist.length > 32) hist.shift();
    if (f.rms > GATE) st.lastSound = f.t;

    // Onset after silence: sound starting where there was none (the first
    // note, or after a pause), where flux alone has no clear peak yet.
    const fromSilence = silentRun >= 3 && f.rms > 2 * GATE;
    silentRun = f.rms > GATE ? 0 : silentRun + 1;
    if (fromSilence && f.t - lastOnset > 0.07) {
      lastOnset = f.t;
      const o = { t: f.t, frame: frameNo, flux: f.flux };
      st.onsets.push(o);
      pending.push(o);
    }

    // Onset: a local peak in flux well above its recent level (last ~0.6 s),
    // and clearly above the floor that background noise keeps up all the
    // time (1.25 x the median of the last ~2 s), while sounding.
    fluxHist.push(f.flux);
    if (fluxHist.length > 170) fluxHist.shift();
    if (hist.length >= 3 && !fromSilence) {
      const [a, b, c] = hist.slice(-3);
      const recent = fluxHist.slice(-50);
      const mean = recent.reduce((x, y) => x + y, 0) / recent.length;
      const sd = Math.sqrt(recent.reduce((x, y) => x + (y - mean) ** 2, 0) / recent.length);
      const floor = 1.25 * [...fluxHist].sort((x, y) => x - y)[fluxHist.length >> 1];
      if (b.flux > a.flux && b.flux >= c.flux && b.flux > Math.max(mean + 1.5 * sd, floor) && b.rms > GATE && b.t - lastOnset > 0.07) {
        lastOnset = b.t;
        const o = { t: b.t, frame: frameNo - 1, flux: b.flux };
        st.onsets.push(o);
        pending.push(o);
      }
    }
    // Judge an onset 6 frames (~70 ms) later, when its pitch has settled.
    while (pending.length && frameNo - pending[0].frame >= 7) {
      const o = pending.shift();
      const i = hist.findIndex((h) => h.t >= o.t);
      if (i < 0) continue;
      const before = hist[Math.max(0, i - 2)].sal;
      const after = new Float32Array(128);
      const span = hist.slice(i + 2, i + 7);
      for (const h of span) for (let m = 0; m < 128; m++) after[m] += h.sal[m] / span.length;
      const newSal = after.map((v, m) => Math.max(0, v - before[m]));
      // Tonality of what is new: a struck note adds a few strong pitches,
      // noise adds a little everywhere.
      let total = 0, top = [0, 0, 0];
      for (let m = 28; m < 100; m++) {
        total += newSal[m];
        if (newSal[m] > top[2]) top = [...top, newSal[m]].sort((x, y) => y - x).slice(0, 3);
      }
      o.clarity = total > 0 ? (top[0] + top[1] + top[2]) / total : 0;
      o.newSal = newSal; o.sal = after; // (kept for offline analysis)
      if (!st.done) decide(o, newSal, after);
    }
  }

  // Where the alignment says the player is now, in beats. It can jump when
  // the alignment changes its mind; beatAt() smooths it for display.
  function targetAt(t) {
    if (!st.started) return 0;
    let beat = st.anchorBeat + (t - st.anchorTime) / st.spb;
    // During the warm-up, don't run far past the next note before it is
    // heard: wait about there rather than run ahead on a tempo that isn't
    // known yet. A little way on is allowed, in case the note was missed; in
    // silence, wait right at it. After the warm-up the player is taken to
    // keep going at the tempo: no waiting.
    const next = events[st.idx + 1];
    if (next && warm(st.anchorBeat)) {
      const after = events[st.idx + 2];
      const slack = after && t - st.lastSound < 0.5 ? 0.5 * (after.beat - next.beat) : 0;
      beat = Math.min(beat, next.beat + slack);
    }
    return Math.max(0, beat);
  }

  // The caret (beats, in playing order, so repeats still move forward). It
  // glides: behind the target it speeds up, by more the further behind, but
  // never beyond CATCH_MAX x the tempo; ahead of it, it slows down and stops
  // to wait for the player. It only goes back when the target has stayed well
  // behind for a while (the caret had run ahead on a wrong guess), and then
  // glides back too. Call with rising t (each display frame).
  const cur = { beat: 0, t: null, behindSince: null };
  function beatAt(t) {
    const target = targetAt(t);
    // (Up to 0.5 s per call: a busy or hidden page may draw only a few frames
    // a second, and the caret must still keep up; CATCH_MAX bounds its speed.)
    const dt = cur.t === null ? 0 : Math.min(0.5, Math.max(0, t - cur.t));
    cur.t = t;
    if (!st.started) return (cur.beat = 0);
    const v = 1 / st.spb; // beats per second
    const gap = target - cur.beat;
    if (gap >= 0) {
      cur.behindSince = null;
      cur.beat += Math.min(gap, v * Math.min(CATCH_MAX, 1 + CATCH * gap) * dt);
    } else if (gap > -BACK_AFTER_BEATS) {
      cur.behindSince = null;
      // Ahead: slow down, then wait. (The target itself keeps moving at the
      // tempo after the warm-up, so the caret only waits until it has caught up.)
      cur.beat += v * Math.max(0, 1 + gap / WAIT) * dt;
    } else {
      cur.behindSince ??= t;
      if (t - cur.behindSince > BACK_AFTER_S) cur.beat = Math.max(target, cur.beat - v * CATCH_MAX * dt);
    }
    return cur.beat;
  }

  return { onFrame, beatAt, targetAt, state: st };
}

// ---------------------------------------------------------------------------
// The onset net (ml/onset_train.py): from the analyzer's bands (f.fb), per
// frame: a note of each pitch starts (on), sounds (fr), some note starts (g).
// It looks ONSET_LOOKAHEAD frames ahead. Loaded on demand (?onsets=net, or
// followOfflineNet).
const ONSET_MODEL = 'ml/model/onset-net.onnx';
const APP_URL = document.currentScript?.src || location.href; // model paths are relative to app.js
const ONSET_P_LO = 36, ONSET_P_N = 60, ONSET_LOOKAHEAD = 2, ONSET_CONTEXT = 40;
let onsetNet = null;
async function loadOnsetNet(file = ONSET_MODEL) {
  if (onsetNet?.file === file) return onsetNet;
  const r = await fetch(new URL(file, APP_URL));
  if (!r.ok) throw new Error(`no onset net at ${file}`);
  await loadOrt();
  const session = await ort.InferenceSession.create(new Uint8Array(await r.arrayBuffer()), { executionProviders: ['wasm'] });
  // The first run sets things up (over a second): do it now, not mid-song.
  await session.run({ x: new ort.Tensor('float32', new Float32Array(50 * FB_N), [1, 50, FB_N]) });
  onsetNet = { file, session };
  return onsetNet;
}

// The net over a list of band frames, in chunks (each with ONSET_CONTEXT
// frames before it and ONSET_LOOKAHEAD after: the same as one long run).
// Returns { on, fr: Float32Array(T * ONSET_P_N), g: Float32Array(T) }.
async function runOnsetNet(fbs, chunk = 1024) {
  const T = fbs.length, out = { on: new Float32Array(T * ONSET_P_N), fr: new Float32Array(T * ONSET_P_N), g: new Float32Array(T) };
  for (let s = 0; s < T; s += chunk) {
    const e = Math.min(T, s + chunk), a = Math.max(0, s - ONSET_CONTEXT), b = Math.min(T, e + ONSET_LOOKAHEAD);
    const x = new Float32Array((b - a) * FB_N);
    for (let k = a; k < b; k++) x.set(fbs[k], (k - a) * FB_N);
    const r = await onsetNet.session.run({ x: new ort.Tensor('float32', x, [1, b - a, FB_N]) });
    out.on.set(r.on.data.subarray((s - a) * ONSET_P_N, (e - a) * ONSET_P_N), s * ONSET_P_N);
    out.fr.set(r.fr.data.subarray((s - a) * ONSET_P_N, (e - a) * ONSET_P_N), s * ONSET_P_N);
    out.g.set(r.g.data.subarray(s - a, e - a), s);
  }
  return out;
}

// Live: frames get the net's output as they come in, STEP at a time (each run
// sees up to ONSET_CONTEXT frames before and ONSET_LOOKAHEAD after them, so the
// result is the same as offline), and are handed on in order. About 3 ms of
// compute per 4 frames (46 ms of audio): ~0.6 ms per run plus 63 us per frame.
function createOnsetStream(deliver, STEP = 4) {
  const buf = []; // buf[i] is frame base + i
  let base = 0, next = 0, busy = false;
  const stats = { runs: 0, ms: 0, frames: 0, maxMs: 0 };
  async function pump() {
    if (busy) return;
    busy = true;
    try {
      while (base + buf.length - next >= STEP + ONSET_LOOKAHEAD) {
        const s = next, e = next + STEP, a = Math.max(base, s - ONSET_CONTEXT), b = e + ONSET_LOOKAHEAD;
        const x = new Float32Array((b - a) * FB_N);
        for (let k = a; k < b; k++) x.set(buf[k - base].fb, (k - a) * FB_N);
        const t0 = performance.now();
        const r = await onsetNet.session.run({ x: new ort.Tensor('float32', x, [1, b - a, FB_N]) });
        const ms = performance.now() - t0;
        stats.runs++;
        stats.ms += ms;
        stats.maxMs = Math.max(stats.maxMs, ms);
        stats.frames += STEP;
        for (let k = s; k < e; k++) {
          const j = k - a;
          const f = buf[k - base];
          f.net = { on: r.on.data.slice(j * ONSET_P_N, (j + 1) * ONSET_P_N), fr: r.fr.data.slice(j * ONSET_P_N, (j + 1) * ONSET_P_N), g: r.g.data[j] };
          deliver(f);
        }
        next = e;
        if (next - base > 4 * ONSET_CONTEXT) {
          const drop = next - base - ONSET_CONTEXT;
          buf.splice(0, drop);
          base += drop;
        }
      }
    } finally {
      busy = false;
    }
  }
  return { push: (f) => (buf.push(f), pump()), stats };
}

// followOffline with the onset net. Live, the net's output for a frame exists
// only once ONSET_LOOKAHEAD more frames have come in, so the follower gets
// each frame that much later here too.
async function followOfflineNet(score, audioBuffer, options = {}) {
  await loadOnsetNet(options.model);
  const events = playAlongEvents(score);
  const follower = createFollower(events, { beatsPerBar: score.beatsPerBar || 4, ...options, net: true });
  const analyzer = createAnalyzer(audioBuffer.sampleRate);
  const chans = Array.from({ length: audioBuffer.numberOfChannels }, (_, c) => audioBuffer.getChannelData(c));
  const frames = [], nows = [];
  const BLOCK = 128;
  for (let i = 0; i < chans[0].length; i += BLOCK) {
    const n = Math.min(BLOCK, chans[0].length - i);
    const mono = new Float32Array(n);
    for (const ch of chans) for (let k = 0; k < n; k++) mono[k] += ch[i + k] / chans.length;
    for (const f of analyzer.push(mono)) {
      frames.push(f);
      nows.push((i + n) / audioBuffer.sampleRate);
    }
  }
  const o = await runOnsetNet(frames.map((f) => f.fb));
  const trace = [];
  for (let k = 0; k < frames.length; k++) {
    const f = frames[k];
    f.net = { on: o.on.subarray(k * ONSET_P_N, (k + 1) * ONSET_P_N), fr: o.fr.subarray(k * ONSET_P_N, (k + 1) * ONSET_P_N), g: o.g[k] };
    follower.onFrame(f);
    const now = nows[Math.min(frames.length - 1, k + ONSET_LOOKAHEAD)];
    trace.push({ t: now, beat: follower.beatAt(now) });
  }
  return { events, follower, trace, net: o };
}

// Runs the whole follower on decoded audio, faster than real time (testing).
// trace: the caret position (beat) the live display would show at each frame.
function followOffline(score, audioBuffer, options) {
  const events = playAlongEvents(score);
  const follower = createFollower(events, { beatsPerBar: score.beatsPerBar || 4, ...options });
  const analyzer = createAnalyzer(audioBuffer.sampleRate);
  const chans = Array.from({ length: audioBuffer.numberOfChannels }, (_, c) => audioBuffer.getChannelData(c));
  const trace = [];
  const BLOCK = 128; // like the live audio blocks
  for (let i = 0; i < chans[0].length; i += BLOCK) {
    const n = Math.min(BLOCK, chans[0].length - i);
    const mono = new Float32Array(n);
    for (const ch of chans) for (let k = 0; k < n; k++) mono[k] += ch[i + k] / chans.length;
    for (const f of analyzer.push(mono)) {
      follower.onFrame(f);
      const now = (i + n) / audioBuffer.sampleRate;
      trace.push({ t: now, beat: follower.beatAt(now) });
    }
  }
  return { events, follower, trace };
}

// Debug overlay: a box around every detected staff; for TAB staffs also the
// bar lines (red) and bar numbers, counted from firstBar + 1 in page order.
function drawOverlay(w, h, staffs, firstBar) {
  const overlay = document.createElement('canvas');
  overlay.className = 'overlay';
  overlay.width = w;
  overlay.height = h;
  const ctx = overlay.getContext('2d');
  ctx.lineWidth = 2;
  ctx.font = 'bold 16px system-ui, sans-serif';
  let tabNo = 0;
  for (const s of staffs) {
    const top = s.lines[0] - s.spacing / 2;
    const height = s.lines[s.lines.length - 1] - s.lines[0] + s.spacing;
    if (s.kind === 'tab') {
      ctx.fillStyle = 'rgba(0, 102, 204, 0.15)';
      ctx.fillRect(s.x0, top, s.x1 - s.x0, height);
      ctx.strokeStyle = '#06c';
      ctx.strokeRect(s.x0, top, s.x1 - s.x0, height);
      ctx.fillStyle = '#06c';
      ctx.fillText(`TAB ${++tabNo}`, s.x1 + 6, top + 14);
      ctx.fillStyle = 'rgba(220, 0, 0, 0.6)';
      for (const b of s.barlines) ctx.fillRect(b.x0 - 1, top, b.x1 - b.x0 + 3, height);
      // Bar numbers, colored by how well the bar's timing adds up.
      const BAR_COLORS = { complete: '#080', aligned: '#06c', estimated: '#e07000', 'tab-only': '#a0a' };
      s.bars.forEach((b, i) => {
        ctx.fillStyle = BAR_COLORS[s.barInfo?.[i]?.status] || '#c00';
        ctx.fillText(String(firstBar + i + 1), b.x0 + 6, top + height + 16);
      });
      firstBar += s.bars.length;
      // Recognized fret numbers: a box on the digits, the value just right of it.
      ctx.save();
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.lineWidth = 1;
      const CHECK_COLORS = { ok: '#080', corrected: '#06c', mismatch: '#d00', 'no-head': '#e07000' };
      for (const n of s.notes) {
        ctx.strokeStyle = ctx.fillStyle = CHECK_COLORS[n.check] || '#a0a';
        ctx.strokeRect(n.box.x0 - 0.5, n.box.y0 - 0.5, n.box.x1 - n.box.x0 + 1, n.box.y1 - n.box.y0 + 1);
        ctx.fillText(String(n.fret), n.box.x1 + 2, n.box.y0 + 4);
      }
      // Candidates that were not read as digits.
      ctx.strokeStyle = '#e07000';
      ctx.setLineDash([3, 2]);
      for (const r of s.rejected) ctx.strokeRect(r.box.x0 - 0.5, r.box.y0 - 0.5, r.box.w + 1, r.box.h + 1);
      ctx.restore();
    } else {
      ctx.strokeStyle = 'rgba(0, 150, 0, 0.7)';
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(s.x0, top, s.x1 - s.x0, height);
      ctx.setLineDash([]);
      // Note heads: filled ones solid outline, hollow ones dashed.
      ctx.save();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#c0c';
      for (const h of s.heads || []) {
        ctx.setLineDash(h.hollow ? [3, 2] : []);
        ctx.strokeRect(h.x0, h.y0, h.x1 - h.x0, h.y1 - h.y0);
      }
      ctx.restore();
    }
  }
  return overlay;
}

// Dev tool: ?review=<name> reviews the true position of a real recording
// (ml/review.js; needs ml/serve.py to save).
if (new URLSearchParams(location.search).has('review')) {
  const s = document.createElement('script');
  s.src = 'ml/review.js';
  document.body.appendChild(s);
}
