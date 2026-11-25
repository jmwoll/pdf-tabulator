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

    const staffs = detectStaffs(ctx.getImageData(0, 0, canvas.width, canvas.height));
    console.log(`page ${n}:`, staffs);
    pageEl.appendChild(drawOverlay(canvas.width, canvas.height, staffs));
  }
}

// ---------------------------------------------------------------------------
// Staff detection
//
// Staff lines are the only marks that run across most of the page width, so
// counting dark pixels per pixel row gives a sharp peak for every staff line.
// Peaks that repeat at an even spacing form a staff: 6 lines = TAB, 5 = notation.
// Returns [{ kind: 'tab' | 'notation', lines: [y, ...], spacing, x0, x1 }].

function detectStaffs(img) {
  const { width: w, height: h, data } = img;

  // 1. Binarize: 1 = ink, 0 = paper. The cut-off is light on purpose: a thin
  //    line that falls between two pixel rows renders as two mid-grey rows.
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const lum = (data[4 * i] * 299 + data[4 * i + 1] * 587 + data[4 * i + 2] * 114) / 1000;
    dark[i] = data[4 * i + 3] >= 128 && lum < 200 ? 1 : 0;
  }

  // 2. Dark pixels per row.
  const rowCount = new Uint32Array(h);
  for (let y = 0; y < h; y++) {
    let c = 0;
    for (let x = 0, i = y * w; x < w; x++, i++) c += dark[i];
    rowCount[y] = c;
  }

  // 3. A line row stands out sharply from the rows a few pixels above and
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

  // 4. Group lines that follow each other at an even spacing.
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

  // 5. Keep 5- and 6-line groups and find how far each staff runs horizontally:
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

// Debug overlay: a box around every detected staff.
function drawOverlay(w, h, staffs) {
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
    } else {
      ctx.strokeStyle = 'rgba(0, 150, 0, 0.7)';
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(s.x0, top, s.x1 - s.x0, height);
      ctx.setLineDash([]);
    }
  }
  return overlay;
}
