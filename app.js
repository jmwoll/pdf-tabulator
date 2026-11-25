// pdf.js is used only to rasterize pages; all later processing works on the bitmaps.
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const RENDER_SCALE = 2; // 2 x 72 dpi = 144 dpi bitmaps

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
    for (const s of staffs) if (s.kind === 'tab') Object.assign(s, detectBars(ink, s));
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
  const R = 4;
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
    } else {
      ctx.strokeStyle = 'rgba(0, 150, 0, 0.7)';
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(s.x0, top, s.x1 - s.x0, height);
      ctx.setLineDash([]);
    }
  }
  return overlay;
}
