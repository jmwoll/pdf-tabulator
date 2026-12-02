// Digit net training, in the browser (TensorFlow.js), on generated pages.
//
// 1. Every generated PDF is rendered and analyzed like in the app; every
//    glyph candidate the fret reader would look at is recorded.
// 2. Labels come from LilyPond's point-and-click links: each drawn fret
//    number carries a link to its note in the source, and the link's
//    rectangle is the number's box. ml/gen_pieces.py wrote down which string
//    and fret every note is. A candidate inside a fret number's box gets its
//    digit (the n-th glyph of a two-digit number gets the n-th digit); a
//    candidate inside no box is "not a digit" (class 10): stems, beams,
//    slide lines, rests, ...
// 3. Every 10th piece is held out for validation.
//
// URL options (for experiments that must not overwrite the app's net):
//   ?tag=NAME    dataset ml/data/samples-NAME.bin, model ml/model/digit-net-NAME.json
//   ?skip=3,...  leave these sources out of training (they are still evaluated)

const PIECES = 'data/pieces/';
const STYLED = 'data/style/out/'; // LilyPond pieces restyled after library tabs (style_chimera.py), optional
const Q = new URLSearchParams(location.search);
const TAG = (Q.get('tag') || '').replace(/[^\w-]/g, '');
const SAMPLES = TAG ? `samples-${TAG}.bin` : 'samples.bin';
const SKIP = new Set((Q.get('skip') || '').split(',').filter(Boolean).map(Number));
const MODEL = 'digit-net' + (TAG ? '-' + TAG : '') + (SKIP.size ? '-skip' + [...SKIP].sort().join('') : '');
const SOURCE_NAMES = ['LilyPond', 'canvas', 'PDMX', 'restyled'];
const IN = NET_W * NET_H + 3; // grid + extra features
const REC = IN + 4; // + label, validation flag, template prediction, source (0 LilyPond, 1 canvas, 2 PDMX, 3 restyled)
const log = (...a) => {
  const el = document.getElementById('log');
  el.textContent += a.join(' ') + '\n';
  el.scrollTop = el.scrollHeight;
  console.log(...a);
};

let DATA = null; // Float32Array of records
let CROPS = []; // a few labeled crops per class, for looking at

function templatePrediction(ink, box) {
  const best = matchDigit(sampleGrid(ink, box), box.w / box.h, box.h);
  return best.score <= MAX_SCORE ? best.digit : 10;
}

async function piecePages(name, dir = PIECES) {
  const [pdfBytes, meta] = await Promise.all([
    fetch(dir + name + '.pdf', { cache: 'no-store' }).then((r) => r.arrayBuffer()),
    fetch(dir + name + '.json', { cache: 'no-store' }).then((r) => r.json()),
  ]);
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(pdfBytes) }).promise;
  return { pdf, meta };
}

// Glyph candidates of one page, with labels (-1 = ambiguous, skipped).
async function labeledCandidates(page, meta, rng) {
  const viewport = page.getViewport({ scale: RENDER_SCALE });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await page.render({ canvasContext: ctx, viewport }).promise;
  // Some pages slightly blurred: strokes come out thicker or thinner after
  // binarizing, as with other PDF producers and scans.
  if (rng() < 0.4) {
    const c2 = document.createElement('canvas');
    c2.width = canvas.width;
    c2.height = canvas.height;
    const x2 = c2.getContext('2d', { willReadFrequently: true });
    x2.fillStyle = '#fff';
    x2.fillRect(0, 0, c2.width, c2.height);
    x2.filter = `blur(${(0.4 + rng() * 0.9).toFixed(2)}px)`;
    x2.drawImage(canvas, 0, 0);
    ctx.drawImage(c2, 0, 0);
  }
  const img = binarize(ctx.getImageData(0, 0, canvas.width, canvas.height));
  const staffs = detectStaffs(img).filter((s) => s.kind === 'tab');

  digitSamples = [];
  for (const s of staffs) {
    Object.assign(s, detectBars(img, s));
    detectFrets(img, s);
  }
  const samples = digitSamples;
  digitSamples = null;

  // Fret-number boxes from the links.
  const links = [];
  for (const a of await page.getAnnotations()) {
    const url = a.unsafeUrl || a.url || '';
    const m = /:(\d+):(\d+):\d+$/.exec(url);
    if (!m) continue;
    const note = meta.notes[`${m[1]}:${m[2]}`];
    if (!note) continue;
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
    const r = { x0: Math.min(x1, x2), y0: Math.min(y1, y2), x1: Math.max(x1, x2), y1: Math.max(y1, y2), string: note[0], fret: note[1] };
    const cy = (r.y0 + r.y1) / 2;
    // Only the tab's copy of the note (the notation's head links to it too).
    const staff = staffs.find((s) => cy > s.lines[0] - s.spacing / 2 && cy < s.lines[5] + s.spacing / 2);
    if (!staff) continue;
    const string = 1 + staff.lines.reduce((bi, L, i) => (Math.abs(L - cy) < Math.abs(staff.lines[bi] - cy) ? i : bi), 0);
    if (string !== r.string) continue;
    links.push({ ...r, staff, members: [] });
  }

  for (const c of samples) {
    const cx = c.box.x0 + c.box.w / 2, cy = c.box.y0 + c.box.h / 2;
    const hits = links.filter((l) => l.staff === c.staff && l.string === c.string && cx >= l.x0 - 2 && cx <= l.x1 + 2 && cy >= l.y0 - 2 && cy <= l.y1 + 2);
    if (hits.length === 0) c.label = 10;
    else if (hits.length > 1) c.label = -1;
    else hits[0].members.push(c);
  }
  let expected = 0, found = 0;
  for (const l of links) {
    // Dead notes (fret -1) are drawn as an X: not a digit.
    if (l.fret < 0) {
      for (const c of l.members) c.label = 10;
      continue;
    }
    const digits = String(l.fret);
    expected += digits.length;
    l.members.sort((a, b) => a.box.x0 - b.box.x0);
    const ok = l.members.length === digits.length;
    if (ok) found += digits.length;
    l.members.forEach((c, k) => (c.label = ok ? Number(digits[k]) : -1));
  }
  return { samples, links: links.length, page: canvas, coverage: expected ? found / expected : 1 };
}

// ---------------------------------------------------------------------------
// Second source: tab strips drawn on a canvas. Six lines, and along them fret
// numbers and the other marks tabs print on or next to the strings: letters
// for techniques (H, P, Sl, B, ...), X, ~, brackets, slashes. Many fonts the
// browser has, weights, sizes, line thicknesses, white-out or not. This gives
// the "not a digit" class most of its examples.

const STRIP_FONTS = ['Arial', 'Helvetica', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Times New Roman', 'Georgia',
  'Palatino', 'Courier New', 'Menlo', 'Gill Sans', 'Futura', 'Avenir', 'Optima', 'American Typewriter', 'Arial Narrow', 'sans-serif', 'serif'];
const JUNK = ['H', 'P', 'S', 'Sl', 'B', 'h', 'p', 's', 'sl', 'b', 'x', 'X', '~', '(', ')', '/', '\\', '<', '>', '*',
  'T', 'r', 'R', 'L', 'PM', 'A', 'V', 'tr', 'let', '†', '♪', '♯', '♭', '°', '+', '-', '=', '^', 'v', 'u', 'n', 'o', 'O', 'q', 'g', 'z'];

function syntheticStrip(rng) {
  const sp = Math.round(18 + rng() * 26);
  const W = 1800, H = Math.round(9 * sp);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000';
  const lineW = 1 + Math.floor(rng() * 4);
  const lines = Array.from({ length: 6 }, (_, i) => Math.round(2 * sp + i * sp));
  for (const y of lines) ctx.fillRect(20, y - Math.floor(lineW / 2), W - 40, lineW);
  for (const x of [20, W - 22]) ctx.fillRect(x, lines[0], 2 + Math.floor(rng() * 2), lines[5] - lines[0] + 1);

  const font = STRIP_FONTS[Math.floor(rng() * STRIP_FONTS.length)];
  const weight = rng() < 0.35 ? 'bold' : 'normal';
  const style = rng() < 0.25 ? 'italic' : 'normal';
  const whiteout = rng() < 0.5;
  const drawn = []; // { string, x0, x1, label }
  let x = 60 + rng() * sp;
  while (x < W - 80) {
    const string = 1 + Math.floor(rng() * 6);
    const isDigit = rng() < 0.6;
    const text = isDigit ? String(rng() < 0.7 ? Math.floor(rng() * 10) : Math.floor(rng() * 25)) : JUNK[Math.floor(rng() * JUNK.length)];
    const h = sp * (0.45 + rng() * 0.4) * (isDigit ? 1 : 0.7 + rng() * 0.6);
    ctx.font = `${style} ${weight} ${(h / 0.72).toFixed(1)}px ${font}`;
    const m = ctx.measureText(text);
    const ink = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    const y = lines[string - 1] + (m.actualBoundingBoxAscent - ink / 2) + (isDigit ? 0 : (rng() - 0.5) * 0.3 * sp);
    if (whiteout) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(x - 2, lines[string - 1] - ink / 2 - 1, m.width + 4, ink + 2);
      ctx.fillStyle = '#000';
    }
    let cx = x;
    for (const ch of text) {
      const cm = ctx.measureText(ch);
      ctx.fillText(ch, cx, y);
      drawn.push({ string, x0: cx - cm.actualBoundingBoxLeft, x1: cx + cm.actualBoundingBoxRight, label: isDigit ? Number(ch) : 10 });
      cx += cm.width;
    }
    x = cx + sp * (0.5 + rng() * 1.5);
  }

  if (rng() < 0.4) {
    const c2 = document.createElement('canvas');
    c2.width = W;
    c2.height = H;
    const x2 = c2.getContext('2d');
    x2.filter = `blur(${(0.4 + rng() * 0.8).toFixed(2)}px)`;
    x2.drawImage(c, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(c2, 0, 0);
  }
  const img = binarize(ctx.getImageData(0, 0, W, H));
  // The staff is known (detectStaffs needs a page-sized image).
  const mid = (lineW - 1) / 2 - Math.floor(lineW / 2);
  const staff = { kind: 'tab', lines: lines.map((y) => y + mid), spacing: sp, x0: 20, x1: W - 21 };
  Object.assign(staff, detectBars(img, staff));
  digitSamples = [];
  detectFrets(img, staff);
  const samples = digitSamples;
  digitSamples = null;
  for (const s of samples) {
    const cxs = s.box.x0 + s.box.w / 2;
    const hits = drawn.filter((d) => d.string === s.string && cxs >= d.x0 - 2 && cxs <= d.x1 + 2);
    s.label = hits.length === 1 ? hits[0].label : hits.length === 0 ? 10 : -1;
  }
  return { samples, page: c };
}

// ---------------------------------------------------------------------------
// Third source: real MuseScore engravings from PDMX (public-domain / CC0
// scores, dataset CC BY 4.0; see README). In these PDFs every fret number is
// a text item, so pdf.js gives its value and box. A text item that is all
// digits and sits centred on a line of a detected TAB staff is a fret number;
// candidates in it get its digits like with the LilyPond links. Candidates
// inside any other text item (time signatures in the music font, letters,
// numbers that aren't frets) are skipped: they could be digit-shaped.
// ml/data/pdmx/usable_tab_pdfs.json lists the scores whose PDFs show their
// frets as text and have no license conflict.

const PDMX = 'data/pdmx/';
const PDMX_PAGES_PER_SCORE = 1; // at most this many usable pages per score (up to 2 more are tried); all ~6400 would swamp the other sources

async function pdmxCandidates(page, rng) {
  const viewport = page.getViewport({ scale: RENDER_SCALE });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await page.render({ canvasContext: ctx, viewport }).promise;
  if (rng() < 0.4) {
    const c2 = document.createElement('canvas');
    c2.width = canvas.width;
    c2.height = canvas.height;
    const x2 = c2.getContext('2d', { willReadFrequently: true });
    x2.fillStyle = '#fff';
    x2.fillRect(0, 0, c2.width, c2.height);
    x2.filter = `blur(${(0.4 + rng() * 0.9).toFixed(2)}px)`;
    x2.drawImage(canvas, 0, 0);
    ctx.drawImage(c2, 0, 0);
  }
  const img = binarize(ctx.getImageData(0, 0, canvas.width, canvas.height));
  const staffs = detectStaffs(img).filter((s) => s.kind === 'tab');
  digitSamples = [];
  for (const s of staffs) {
    Object.assign(s, detectBars(img, s));
    detectFrets(img, s);
  }
  const samples = digitSamples;
  digitSamples = null;

  // Text boxes in canvas pixels (baseline at y; glyphs reach ~0.75 em up).
  const frets = [], other = [];
  for (const it of (await page.getTextContent()).items) {
    const str = it.str.trim();
    if (!str) continue;
    const m = pdfjsLib.Util.transform(viewport.transform, it.transform);
    const em = Math.hypot(m[2], m[3]);
    const r = { x0: m[4], x1: m[4] + it.width * RENDER_SCALE, y0: m[5] - 0.8 * em, y1: m[5] + 0.1 * em, members: [] };
    if (/^\d{1,2}$/.test(str)) {
      const cy = m[5] - 0.36 * em;
      const staff = staffs.find((s) => cy > s.lines[0] - s.spacing / 2 && cy < s.lines[5] + s.spacing / 2 && r.x0 > s.x0 - s.spacing && r.x1 < s.x1 + s.spacing);
      if (staff) {
        const i = staff.lines.reduce((bi, L, k) => (Math.abs(L - cy) < Math.abs(staff.lines[bi] - cy) ? k : bi), 0);
        if (Math.abs(staff.lines[i] - cy) < 0.3 * staff.spacing) {
          frets.push({ ...r, staff, string: i + 1, fret: str });
          continue;
        }
      }
    }
    other.push(r);
  }

  const inside = (c, r) => {
    const cx = c.box.x0 + c.box.w / 2, cy = c.box.y0 + c.box.h / 2;
    return cx >= r.x0 - 2 && cx <= r.x1 + 2 && cy >= r.y0 - 2 && cy <= r.y1 + 2;
  };
  for (const c of samples) {
    const hits = frets.filter((f) => f.staff === c.staff && f.string === c.string && inside(c, f));
    if (hits.length > 1 || (hits.length === 0 && other.some((o) => inside(c, o)))) c.label = -1;
    else if (hits.length === 0) c.label = 10;
    else hits[0].members.push(c);
  }
  let expected = 0, found = 0;
  for (const f of frets) {
    expected += f.fret.length;
    f.members.sort((a, b) => a.box.x0 - b.box.x0);
    const ok = f.members.length === f.fret.length;
    if (ok) found += f.fret.length;
    f.members.forEach((c, k) => (c.label = ok ? Number(f.fret[k]) : -1));
  }
  return { samples, links: frets.length, page: canvas, coverage: expected ? found / expected : 0 };
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const STRIPS = 1500;

async function buildDataset() {
  const names = await fetch(PIECES + 'manifest.json', { cache: 'no-store' }).then((r) => r.json());
  const records = [];
  const counts = SOURCE_NAMES.map(() => new Array(11).fill(0)); // per source
  let skipped = 0, links = 0, badPages = 0;
  CROPS = Array.from({ length: 11 }, () => []);
  const rng = makeRng(7);

  const add = (r, val, source) => {
    for (const c of r.samples) {
      if (c.label < 0) { skipped++; continue; }
      counts[source][c.label]++;
      const sp = c.staff?.spacing ?? c.sp;
      const tpl = templatePrediction(c.ink, c.box);
      // Training: the box as found plus two jittered copies (a pixel more or
      // less on each side). Validation: as found only.
      const boxes = [c.box];
      if (!val) for (let k = 0; k < 2; k++) {
        const j = () => Math.round(rng() * 2 - 1);
        const x0 = c.box.x0 + j(), y0 = c.box.y0 + j();
        boxes.push({ x0, y0, w: Math.max(2, c.box.x0 + c.box.w + j() - x0), h: Math.max(2, c.box.y0 + c.box.h + j() - y0) });
      }
      for (const b of boxes) {
        const { grid, extra } = digitInput(c.ink, b, sp);
        const rec = new Float32Array(REC);
        rec.set(grid);
        rec.set(extra, grid.length);
        rec[IN] = c.label;
        rec[IN + 1] = val;
        rec[IN + 2] = tpl;
        rec[IN + 3] = source;
        records.push(rec);
      }
      if (CROPS[c.label].length < 40 && rng() < 0.1) CROPS[c.label].push(cropOf(r.page, c.box, sp));
    }
  };

  for (let n = 0; n < names.length; n++) {
    const { pdf, meta } = await piecePages(names[n]);
    for (let p = 1; p <= pdf.numPages; p++) {
      const r = await labeledCandidates(await pdf.getPage(p), meta, rng);
      links += r.links;
      // A page where most fret numbers didn't come out as the expected glyphs
      // has a rendering the reader can't handle (e.g. digits taller than the
      // string spacing); its "not a digit" labels would be wrong too.
      if (r.coverage < 0.8) { badPages++; continue; }
      add(r, n % 10 === 0 ? 1 : 0, 0);
    }
    if (n % 20 === 19 || n === names.length - 1) log(`${n + 1}/${names.length} pieces, ${records.length} records, ${links} fret boxes, ${badPages} pages left out, ${skipped} ambiguous skipped`);
  }
  const pdmx = await fetch(PDMX + 'usable_tab_pdfs.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : []));
  let pdmxLinks = 0, pdmxBad = 0, pdmxPages = 0;
  for (let n = 0; n < pdmx.length; n++) {
    let pdf;
    try {
      pdf = await pdfjsLib.getDocument(PDMX + 'tab_pdfs/' + pdmx[n]).promise;
    } catch (e) {
      log(`PDMX ${pdmx[n]}: ${e.message}`);
      continue;
    }
    // Pages in random order (first pages would be over-represented otherwise).
    const pages = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    for (let i = pages.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pages[i], pages[j]] = [pages[j], pages[i]];
    }
    let used = 0;
    for (const p of pages.slice(0, PDMX_PAGES_PER_SCORE + 2)) {
      if (used === PDMX_PAGES_PER_SCORE) break;
      const r = await pdmxCandidates(await pdf.getPage(p), rng);
      // No fret numbers on a TAB staff the reader found (4-string bass tab, a
      // page of notation only, ...) or most of them not found as glyphs: leave out.
      if (r.coverage < 0.8) { pdmxBad++; continue; }
      pdmxLinks += r.links;
      pdmxPages++;
      used++;
      // Every 10th score is held out. ml/pdmx_val.py builds validate.html's
      // "pdmx" group from these same scores: keep this rule in step with it.
      add(r, n % 10 === 0 ? 1 : 0, 2);
    }
    pdf.destroy();
    if (n % 50 === 49 || n === pdmx.length - 1) log(`${n + 1}/${pdmx.length} PDMX scores, ${records.length} records, ${pdmxLinks} fret numbers on ${pdmxPages} pages used, ${pdmxBad} pages left out`);
  }
  for (let n = 0; n < STRIPS; n++) {
    const r = syntheticStrip(rng);
    for (const s of r.samples) s.sp = s.staff.spacing;
    add(r, n % 10 === 0 ? 1 : 0, 1);
    if (n % 300 === 299) log(`${n + 1}/${STRIPS} canvas strips, ${records.length} records`);
  }
  // Fourth source: LilyPond pieces whose fret digits and tab lines were redrawn
  // in the style of real tabs from the local library (ml/style_chimera.py).
  // Same labels as LilyPond pieces (the links carry the new glyph boxes).
  // Each piece appears once, in one style, and none is in PIECES.
  const styled = await fetch(STYLED + 'manifest.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : []));
  let styledLinks = 0, styledBad = 0;
  for (let n = 0; n < styled.length; n++) {
    const { pdf, meta } = await piecePages(styled[n], STYLED);
    for (let p = 1; p <= pdf.numPages; p++) {
      const r = await labeledCandidates(await pdf.getPage(p), meta, rng);
      styledLinks += r.links;
      if (r.coverage < 0.8) { styledBad++; continue; }
      add(r, n % 10 === 0 ? 1 : 0, 3);
    }
    pdf.destroy();
    if (n % 50 === 49 || n === styled.length - 1) log(`${n + 1}/${styled.length} restyled pieces, ${records.length} records, ${styledLinks} fret boxes, ${styledBad} pages left out`);
  }
  log('candidates per class (0-9, X = not a digit)\n' + SOURCE_NAMES.map((name, i) => `  ${(name + ':').padEnd(10)}${counts[i].join(' ')}`).join('\n'));
  DATA = new Float32Array(records.length * REC);
  records.forEach((r, i) => DATA.set(r, i * REC));
  await fetch('/save/ml/data/' + SAMPLES, { method: 'POST', body: DATA.buffer });
  log(`saved ml/data/${SAMPLES} (${(DATA.byteLength / 1e6).toFixed(1)} MB)`);
}

function cropOf(page, box, sp) {
  const c = document.createElement('canvas');
  c.width = c.height = 40;
  const cx = box.x0 + box.w / 2, cy = box.y0 + box.h / 2, half = sp * 0.9;
  c.getContext('2d').drawImage(page, cx - half, cy - half, 2 * half, 2 * half, 0, 0, 40, 40);
  return c;
}

function showCrops() {
  const m = document.createElement('canvas');
  m.className = 'montage';
  m.width = 40 * 40;
  m.height = 11 * 42;
  const ctx = m.getContext('2d');
  CROPS.forEach((row, k) => row.forEach((c, i) => ctx.drawImage(c, i * 40, k * 42)));
  document.body.appendChild(m);
}

async function loadDataset() {
  if (DATA) return;
  const r = await fetch('data/' + SAMPLES, { cache: 'no-store' });
  if (!r.ok) throw new Error('no dataset yet: build it first');
  DATA = new Float32Array(await r.arrayBuffer());
}

function tensors(rows) {
  const n = rows.length;
  const grid = new Float32Array(n * NET_W * NET_H), extra = new Float32Array(n * 3), y = new Int32Array(n);
  rows.forEach((i, k) => {
    const o = i * REC;
    grid.set(DATA.subarray(o, o + NET_W * NET_H), k * NET_W * NET_H);
    extra.set(DATA.subarray(o + NET_W * NET_H, o + IN), k * 3);
    y[k] = DATA[o + IN];
  });
  return {
    grid: tf.tensor4d(grid, [n, NET_H, NET_W, 1]),
    extra: tf.tensor2d(extra, [n, 3]),
    y: tf.oneHot(tf.tensor1d(y, 'int32'), 11),
    labels: y,
  };
}

function buildModel() {
  const gridIn = tf.input({ shape: [NET_H, NET_W, 1] });
  const extraIn = tf.input({ shape: [3] });
  let x = tf.layers.conv2d({ filters: 16, kernelSize: 3, padding: 'same', activation: 'relu' }).apply(gridIn);
  x = tf.layers.maxPooling2d({ poolSize: 2 }).apply(x);
  x = tf.layers.conv2d({ filters: 32, kernelSize: 3, padding: 'same', activation: 'relu' }).apply(x);
  x = tf.layers.maxPooling2d({ poolSize: 2 }).apply(x);
  x = tf.layers.flatten().apply(x);
  x = tf.layers.concatenate().apply([x, extraIn]);
  x = tf.layers.dense({ units: 64, activation: 'relu' }).apply(x);
  x = tf.layers.dropout({ rate: 0.2 }).apply(x);
  const out = tf.layers.dense({ units: 11, activation: 'softmax' }).apply(x);
  const model = tf.model({ inputs: [gridIn, extraIn], outputs: out });
  model.compile({ optimizer: tf.train.adam(0.002), loss: 'categoricalCrossentropy', metrics: ['accuracy'] });
  return model;
}

function report(name, labels, pred) {
  const conf = Array.from({ length: 11 }, () => new Array(11).fill(0));
  let ok = 0, digitsOk = 0, digits = 0;
  labels.forEach((t, i) => {
    conf[t][pred[i]]++;
    if (t === pred[i]) ok++;
    if (t < 10) { digits++; if (t === pred[i]) digitsOk++; }
  });
  log(`${name}: ${(100 * ok / labels.length).toFixed(2)} % of all candidates right, digits read right ${(100 * digitsOk / digits).toFixed(2)} % (${digits - digitsOk} of ${digits} wrong)`);
  log('  confusion (rows true 0-9,X; cols predicted):\n' + conf.map((r, k) => `  ${k === 10 ? 'X' : k} ` + r.map((v) => String(v).padStart(5)).join('')).join('\n'));
}

async function train() {
  await loadDataset();
  const n = DATA.length / REC;
  const trainRows = [], valRows = [];
  for (let i = 0; i < n; i++) {
    if (DATA[i * REC + IN + 1]) valRows.push(i);
    else if (!SKIP.has(DATA[i * REC + IN + 3])) trainRows.push(i);
  }
  tf.util.shuffle(trainRows);
  log(`${trainRows.length} training records${SKIP.size ? ` (sources ${[...SKIP].map((k) => SOURCE_NAMES[k]).join(', ')} left out)` : ''}, ${valRows.length} validation records; backend ${tf.getBackend()}`);
  const T = tensors(trainRows), V = tensors(valRows);
  const model = buildModel();
  // A plain training loop rather than model.fit: fit yields to the browser
  // after every batch, which a background tab throttles to a crawl.
  const EPOCHS = 10, BATCH = 256;
  const optimizer = tf.train.adam(0.002);
  const nTrain = trainRows.length;
  for (let e = 0; e < EPOCHS; e++) {
    if (e === 6) optimizer.learningRate = 0.0005;
    const order = tf.util.createShuffledIndices(nTrain);
    let lossSum = 0, batches = 0;
    for (let b = 0; b + BATCH <= nTrain; b += BATCH) {
      const idx = tf.tensor1d(Int32Array.from(order.subarray(b, b + BATCH)), 'int32');
      const loss = optimizer.minimize(() => {
        const p = model.apply([tf.gather(T.grid, idx), tf.gather(T.extra, idx)], { training: true });
        return tf.losses.softmaxCrossEntropy(tf.gather(T.y, idx), tf.log(tf.clipByValue(p, 1e-7, 1)));
      }, true);
      if (batches % 50 === 0) lossSum += (await loss.data())[0];
      loss.dispose();
      idx.dispose();
      batches++;
      if (batches % 100 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    const valAcc = tf.tidy(() => model.predict([V.grid, V.extra]).argMax(-1).equal(V.y.argMax(-1)).mean().dataSync()[0]);
    log(`epoch ${e + 1}: loss ${(lossSum / Math.ceil(batches / 50)).toFixed(4)}, val acc ${valAcc.toFixed(4)}`);
  }
  const pred = Array.from(model.predict([V.grid, V.extra]).argMax(-1).dataSync());
  const tplPred = valRows.map((i) => DATA[i * REC + IN + 2]);
  for (const [src, name] of SOURCE_NAMES.entries()) {
    const idx = valRows.map((r, k) => k).filter((k) => DATA[valRows[k] * REC + IN + 3] === src);
    if (!idx.length) continue;
    report(`net on ${name} validation`, idx.map((k) => V.labels[k]), idx.map((k) => pred[k]));
    report(`templates on ${name} validation`, idx.map((k) => V.labels[k]), idx.map((k) => tplPred[k]));
  }

  // Export in the layout runDigitNet expects.
  const b64 = (t) => {
    const u8 = new Uint8Array(t.dataSync().buffer);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const layers = [];
  let firstDense = true;
  const dense = model.layers.filter((l) => l.getClassName() === 'Dense');
  for (const l of model.layers) {
    const cls = l.getClassName();
    if (cls === 'Conv2D') layers.push({ type: 'conv', out: l.getConfig().filters, w: b64(l.getWeights()[0]), b: b64(l.getWeights()[1]) });
    if (cls === 'Dense') {
      layers.push({ type: 'dense', out: l.getConfig().units, concatExtra: firstDense, last: l === dense[dense.length - 1], w: b64(l.getWeights()[0]), b: b64(l.getWeights()[1]) });
      firstDense = false;
    }
  }
  const json = JSON.stringify({ input: { w: NET_W, h: NET_H, extra: 3 }, classes: '0-9, 10 = not a digit', layers });
  await fetch(`/save/ml/model/${MODEL}.json`, { method: 'POST', body: json });
  log(`saved ml/model/${MODEL}.json (${(json.length / 1024).toFixed(0)} KB)`);

  // Check that the plain-JS forward pass in app.js matches TensorFlow.js.
  const f32 = (s) => new Float32Array(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer);
  digitNet = { layers: layers.map((l) => ({ ...l, w: f32(l.w), b: f32(l.b) })) };
  const tfP = model.predict([V.grid.slice(0, 200), V.extra.slice(0, 200)]).arraySync();
  let maxDiff = 0;
  for (let k = 0; k < 200; k++) {
    const o = valRows[k] * REC;
    const p = runDigitNet({ grid: DATA.subarray(o, o + NET_W * NET_H), extra: DATA.subarray(o + NET_W * NET_H, o + IN) });
    for (let c = 0; c < 11; c++) maxDiff = Math.max(maxDiff, Math.abs(p[c] - tfP[k][c]));
  }
  log(`app.js forward pass vs TensorFlow.js: max difference ${maxDiff.toExponential(2)}`);
}

const run = (f) => async () => {
  try { await f(); } catch (e) { log('ERROR', e.message); console.error(e); }
};
document.getElementById('build').onclick = run(buildDataset);
document.getElementById('train').onclick = run(train);
document.getElementById('peek').onclick = showCrops;
window.TRAIN = { buildDataset, train, showCrops };
