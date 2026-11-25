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
  let barNo = 0; // bars counted so far, in page order (not playing order)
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
    for (const s of staffs) {
      if (s.kind !== 'tab') continue;
      Object.assign(s, detectBars(ink, s));
      Object.assign(s, detectFrets(ink, s));
    }
    console.log(`page ${n}:`, staffs);
    pageEl.appendChild(drawOverlay(canvas.width, canvas.height, staffs, barNo));
    for (const s of staffs) if (s.bars) barNo += s.bars.length;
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
  const top = Math.round(staff.lines[0]);
  const bottom = Math.round(staff.lines[staff.lines.length - 1]);
  const need = 0.9 * (bottom - top + 1);

  // 1. Columns inked over (nearly) the full staff height; merge touching columns.
  const runs = [];
  for (let x = staff.x0; x <= staff.x1; x++) {
    let c = 0;
    for (let y = top; y <= bottom; y++) c += dark[y * w + x];
    if (c < need) continue;
    const last = runs[runs.length - 1];
    if (last && last.x1 === x - 1) last.x1 = x;
    else runs.push({ x0: x, x1: x });
  }

  // 2. Merge runs that sit close together into one (double) bar line.
  const barlines = [];
  for (const r of runs) {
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

  // 4. Bars are the spaces between consecutive bar lines.
  const bars = [];
  for (let i = 1; i < barlines.length; i++) {
    bars.push({ x0: barlines[i - 1].x1, x1: barlines[i].x0 });
  }
  return { barlines, bars };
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
  for (const b of staff.barlines) for (let x = b.x0 - 1; x <= b.x1 + 1; x++) barCol.add(x);

  const minInk = Math.max(2, Math.round(0.2 * sp));
  const notes = [];
  const rejected = []; // candidates that were not taken, for debugging
  staff.lines.forEach((L, i) => {
    const yTop = Math.round(L - sp / 2), yBot = Math.round(L + sp / 2);
    const ink = (x, y) => !lineRow.has(y) && dark[y * w + x];
    // Ink of the digit itself: on a line row, a pixel counts only if the digit
    // continues right above and below the line (the sides of a 0, the waist of
    // an 8), so the line itself disappears.
    const digitInk = (x, y) => {
      if (!lineRow.has(y)) return dark[y * w + x];
      let ya = y, yb = y;
      while (lineRow.has(ya)) ya--;
      while (lineRow.has(yb)) yb++;
      return dark[ya * w + x] && dark[yb * w + x];
    };

    // 1.-2. Runs of inked columns; a run is a digit candidate if at least one
    //      column has real ink (thin parts like the flag of a 1 stay attached).
    const runs = [];
    for (let x = staff.x0; x <= staff.x1; x++) {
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
      const h = bottom - top + 1, wd = r.x1 - r.x0 + 1;
      const box = { x0: r.x0, y0: top, w: wd, h };
      const reason = outside ? 'taller than a digit' : h < 0.5 * sp ? 'too low' : wd > sp ? 'too wide' : null;
      if (reason) {
        rejected.push({ string: i + 1, box, reason });
        continue;
      }

      // 3. Recognize.
      const best = matchDigit(sampleGrid(digitInk, box), wd / h, h);
      if (best.score <= MAX_SCORE) digits.push({ ...box, digit: best.digit, score: best.score });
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
          box: { x0: d.x0, y0: d.y0, x1: d.x0 + d.w, y1: d.y0 + d.h },
        });
      }
    }
  });
  notes.sort((a, b) => a.x - b.x || a.string - b.string);
  return { notes, rejected };
}

// Scale the box to a GRID_W x GRID_H grid of ink coverage (0..1), sampling
// 3x3 points per cell.
function sampleGrid(isInk, box) {
  const g = new Float32Array(GRID_W * GRID_H);
  for (let r = 0; r < GRID_H; r++) {
    for (let c = 0; c < GRID_W; c++) {
      let n = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const x = Math.floor(box.x0 + ((c + (sx + 0.5) / 3) / GRID_W) * box.w);
          const y = Math.floor(box.y0 + ((r + (sy + 0.5) / 3) / GRID_H) * box.h);
          n += isInk(x, y) ? 1 : 0;
        }
      }
      g[r * GRID_W + c] = n / 9;
    }
  }
  return g;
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
function matchDigit(grid, aspect, height) {
  let best = { digit: -1, score: Infinity };
  for (const t of getDigitTemplates(height)) {
    let sum = 0;
    for (let i = 0; i < grid.length; i++) sum += Math.abs(grid[i] - t.grid[i]);
    const score = sum / grid.length + 0.25 * Math.abs(Math.log(aspect / t.aspect));
    if (score < best.score) best = { digit: t.digit, score };
  }
  return best;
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
      ctx.fillStyle = '#c00';
      s.bars.forEach((b, i) => ctx.fillText(String(firstBar + i + 1), b.x0 + 6, top + height + 16));
      firstBar += s.bars.length;
      // Recognized fret numbers: a box on the digits, the value just right of it.
      ctx.save();
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.lineWidth = 1;
      for (const n of s.notes) {
        ctx.strokeStyle = ctx.fillStyle = n.score > MAX_SCORE * 0.7 ? '#e07000' : '#a0a';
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
    }
  }
  return overlay;
}
