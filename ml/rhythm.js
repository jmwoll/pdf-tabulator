// Rhythm net training, in the browser (TensorFlow.js), on PDMX scores.
//
// 1. Each training PDF goes through the full pipeline (rhythm net off), so
//    the features are exactly what the app will see.
// 2. Its MusicXML gives the true onsets: per measure, every tab note
//    (string, fret) with its onset in beats.
// 3. The pipeline's bars (page order) are aligned with the measures by their
//    fret numbers; inside an aligned bar each fret number is matched to a
//    MusicXML note with the same string and fret, in order. An event's
//    target is its notes' onset on the 1/12-beat grid.
// 4. Every 10th piece is held out for validation (on top of the PDMX scores
//    held out for validate.html, which are not in this set at all).

const DIR = 'data/pdmx_rhythm/';
const TMAX = 48;
const log = (...a) => {
  const el = document.getElementById('log');
  el.textContent += a.join(' ') + '\n';
  el.scrollTop = el.scrollHeight;
  console.log(...a);
};

// MusicXML -> measures [{ L, notes: [{ onset, string, fret }] }] of the part
// with the most fret-numbered notes. Onsets in quarter-note beats.
function parseMusicXml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  let best = null;
  for (const part of doc.querySelectorAll('part')) {
    let div = 1, L = 4, count = 0;
    const measures = [];
    for (const m of part.querySelectorAll(':scope > measure')) {
      let pos = 0, last = 0, maxPos = 0;
      const seen = new Set(), notes = [];
      for (const el of m.children) {
        const num = (sel) => Number(el.querySelector(sel)?.textContent);
        if (el.tagName === 'attributes') {
          if (el.querySelector('divisions')) div = num('divisions');
          if (el.querySelector('time beats')) L = (num('time beats') * 4) / num('time beat-type');
        } else if (el.tagName === 'backup') pos -= num('duration');
        else if (el.tagName === 'forward') pos += num('duration');
        else if (el.tagName === 'note') {
          if (el.querySelector('grace')) continue;
          const d = num('duration') || 0;
          const chord = !!el.querySelector('chord');
          const onset = chord ? last : pos;
          if (!chord) { last = pos; pos += d; }
          maxPos = Math.max(maxPos, pos);
          const fret = el.querySelector('technical fret'), string = el.querySelector('technical string');
          if (!fret || !string || el.querySelector('rest')) continue;
          const key = `${onset}|${string.textContent}|${fret.textContent}`;
          if (seen.has(key)) continue; // the same note on a linked notation staff
          seen.add(key);
          notes.push({ onset: onset / div, string: Number(string.textContent), fret: Number(fret.textContent) });
        }
      }
      count += notes.length;
      measures.push({ L, len: maxPos / div, notes });
    }
    if (!best || count > best.count) best = { count, measures };
  }
  return best?.measures || [];
}

// Pipeline bars in page order: { tab, b, events }.
function pipelineBars() {
  const out = [];
  for (const tab of lastScore.tabs) for (const b of tab.barInfo) out.push({ tab, b, events: rhythmEvents(tab, b.bar) });
  return out;
}

const keysOf = (notes) => {
  const m = new Map();
  for (const n of notes) m.set(`${n.string}:${n.fret}`, (m.get(`${n.string}:${n.fret}`) || 0) + 1);
  return m;
};
function similarity(pb, mm) {
  const a = keysOf(pb.events.flatMap((e) => e.notes)), b = keysOf(mm.notes);
  let same = 0, na = 0, nb = 0;
  for (const v of a.values()) na += v;
  for (const v of b.values()) nb += v;
  for (const [k, v] of a) same += Math.min(v, b.get(k) || 0);
  return Math.max(na, nb) ? same / Math.max(na, nb) : 0;
}

// Global alignment of bars and measures (skips cost a little).
function alignBars(P, M) {
  const n = P.length, m = M.length, GAP = -0.2;
  const S = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = 1; i <= n; i++) S[i][0] = i * GAP;
  for (let j = 1; j <= m; j++) S[0][j] = j * GAP;
  const sim = (i, j) => similarity(P[i], M[j]);
  const memo = new Map();
  const simm = (i, j) => memo.get(i * 100000 + j) ?? (memo.set(i * 100000 + j, sim(i, j)), memo.get(i * 100000 + j));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    S[i][j] = Math.max(S[i - 1][j] + GAP, S[i][j - 1] + GAP, S[i - 1][j - 1] + simm(i - 1, j - 1) - 0.3);
  }
  const pairs = [];
  for (let i = n, j = m; i > 0 && j > 0; ) {
    if (Math.abs(S[i][j] - (S[i - 1][j - 1] + simm(i - 1, j - 1) - 0.3)) < 1e-9) { pairs.push([i - 1, j - 1]); i--; j--; }
    else if (Math.abs(S[i][j] - (S[i - 1][j] + GAP)) < 1e-9) i--;
    else j--;
  }
  return pairs.reverse().filter(([i, j]) => simm(i, j) >= 0.6);
}

// Targets for one aligned bar: grid onset per event (-1 = unknown).
function targets(pb, mm) {
  const G = Math.round(pb.b.length * RHYTHM_GRID);
  if (Math.abs(mm.L - pb.b.length) > 1e-6) return null; // meter read wrong: skip
  const byKey = new Map();
  for (const n of [...mm.notes].sort((a, c) => a.onset - c.onset)) {
    const k = `${n.string}:${n.fret}`;
    byKey.set(k, [...(byKey.get(k) || []), n]);
  }
  const used = new Map();
  const notes = pb.events.flatMap((e) => e.notes.map((n) => ({ e, n }))).sort((a, c) => a.n.x - c.n.x);
  const got = new Map();
  for (const { e, n } of notes) {
    const k = `${n.string}:${n.fret}`;
    const i = used.get(k) || 0;
    const t = byKey.get(k)?.[i];
    used.set(k, i + 1);
    if (t) got.set(e, [...(got.get(e) || []), t.onset]);
  }
  return pb.events.map((e) => {
    const o = got.get(e);
    if (!o) return -1;
    const g = Math.round(o.sort((a, c) => a - c)[o.length >> 1] * RHYTHM_GRID);
    return g >= 0 && g < G ? g : -1;
  });
}

let SAMPLES = null; // [{ x: Float32Array(T*F), y: Int16Array(T), T, G, val }]

async function buildDataset() {
  rhythmNet = null; // features must come from the rules alone
  const pairs = await fetch(DIR + 'pairs.json', { cache: 'no-store' }).then((r) => r.json());
  SAMPLES = [];
  let bars = 0, aligned = 0, kept = 0, events = 0, labelled = 0;
  for (let n = 0; n < pairs.length; n++) {
    const p = pairs[n];
    try {
      const measures = parseMusicXml(await fetch(DIR + p.ref).then((r) => r.text()));
      await loadPdf(new File([await fetch(DIR + p.pdf).then((r) => r.arrayBuffer())], p.pdf));
      const P = pipelineBars();
      bars += P.length;
      const pairsAB = alignBars(P, measures);
      aligned += pairsAB.length;
      for (const [i, j] of pairsAB) {
        const pb = P[i];
        const T = pb.events.length, G = Math.round(pb.b.length * RHYTHM_GRID);
        if (!T || T > TMAX || G > RHYTHM_MAX) continue;
        const y = targets(pb, measures[j]);
        if (!y || y.filter((v) => v >= 0).length < 0.7 * T) continue;
        SAMPLES.push({ x: rhythmFeatures(pb.tab, pb.b, pb.events), y: Int16Array.from(y), T, G, val: n % 10 === 0, status: pb.b.status });
        kept++;
        events += T;
        labelled += y.filter((v) => v >= 0).length;
      }
    } catch (e) {
      log(`${p.pdf}: ${e.message}`);
    }
    if (n % 20 === 19 || n === pairs.length - 1) log(`${n + 1}/${pairs.length} scores: ${bars} bars, ${aligned} aligned, ${kept} kept (${labelled}/${events} events labelled)`);
  }
  // Save: per bar [T, G, val, statusCode] + T*F features + T targets.
  const codes = { complete: 0, repaired: 1, aligned: 2, estimated: 3, 'tab-only': 4 };
  const size = SAMPLES.reduce((a, s) => a + 4 + s.T * (RHYTHM_F + 1), 0);
  const buf = new Float32Array(size);
  let o = 0;
  for (const s of SAMPLES) {
    buf.set([s.T, s.G, s.val ? 1 : 0, codes[s.status] ?? 5], o); o += 4;
    buf.set(s.x, o); o += s.T * RHYTHM_F;
    buf.set(s.y, o); o += s.T;
  }
  await fetch('/save/ml/data/rhythm_samples.bin', { method: 'POST', body: buf.buffer });
  log(`saved ml/data/rhythm_samples.bin (${SAMPLES.length} bars, ${(buf.byteLength / 1e6).toFixed(1)} MB)`);
}

async function loadDataset() {
  if (SAMPLES) return;
  const r = await fetch('data/rhythm_samples.bin', { cache: 'no-store' });
  if (!r.ok) throw new Error('no dataset yet: build it first');
  const buf = new Float32Array(await r.arrayBuffer());
  const names = ['complete', 'repaired', 'aligned', 'estimated', 'tab-only'];
  SAMPLES = [];
  for (let o = 0; o < buf.length; ) {
    const [T, G, val, code] = buf.subarray(o, o + 4); o += 4;
    const x = buf.slice(o, o + T * RHYTHM_F); o += T * RHYTHM_F;
    const y = Int16Array.from(buf.subarray(o, o + T)); o += T;
    SAMPLES.push({ x, y, T, G, val: val === 1, status: names[code] });
  }
}

// Batch tensors: x [B,TMAX,F], mask [B,TMAX], labels [B,TMAX], class penalty [B,1,RHYTHM_MAX].
function batch(list) {
  const B = list.length;
  const x = new Float32Array(B * TMAX * RHYTHM_F), m = new Float32Array(B * TMAX), w = new Float32Array(B * TMAX);
  const y = new Int32Array(B * TMAX), pen = new Float32Array(B * RHYTHM_MAX);
  list.forEach((s, b) => {
    x.set(s.x, b * TMAX * RHYTHM_F);
    for (let t = 0; t < s.T; t++) {
      m[b * TMAX + t] = 1;
      if (s.y[t] >= 0) { w[b * TMAX + t] = 1; y[b * TMAX + t] = s.y[t]; }
    }
    for (let g = s.G; g < RHYTHM_MAX; g++) pen[b * RHYTHM_MAX + g] = -1e4;
  });
  return {
    x: tf.tensor3d(x, [B, TMAX, RHYTHM_F]),
    mask: tf.tensor3d(m, [B, TMAX, 1]),
    w: tf.tensor2d(w, [B, TMAX]),
    y: tf.oneHot(tf.tensor2d(y, [B, TMAX], 'int32'), RHYTHM_MAX),
    pen: tf.tensor3d(pen, [B, 1, RHYTHM_MAX]),
  };
}

// The net as plain variables, so padded steps can be zeroed after every
// layer (like the JS forward pass, which simply has no steps beyond T).
const ARCH = [
  { type: 'conv', k: 5, dilation: 1, out: 64 },
  { type: 'conv', k: 5, dilation: 2, out: 64 },
  { type: 'conv', k: 5, dilation: 4, out: 64 },
  { type: 'conv', k: 3, dilation: 1, out: 64 },
  { type: 'dense', out: RHYTHM_MAX, last: true },
];
function makeVars() {
  let C = RHYTHM_F;
  return ARCH.map((a) => {
    const shape = a.type === 'conv' ? [a.k, C, a.out] : [C, a.out];
    const fan = a.type === 'conv' ? a.k * C : C;
    const v = { ...a, w: tf.variable(tf.randomNormal(shape, 0, Math.sqrt(2 / fan))), b: tf.variable(tf.zeros([a.out])) };
    C = a.out;
    return v;
  });
}
function forward(vars, x, mask) {
  let h = x;
  for (const v of vars) {
    if (v.type === 'conv') {
      // Dilated 1D convolution as shifted copies (TF.js has no gradient for
      // dilated convolutions): tap j reads step t + (j - half) * dilation.
      const [B, T, C] = h.shape, half = (v.k - 1) >> 1;
      const taps = [];
      for (let j = 0; j < v.k; j++) {
        const s = (j - half) * v.dilation;
        const padded = tf.pad(h, [[0, 0], [Math.max(0, -s), Math.max(0, s)], [0, 0]]);
        taps.push(padded.slice([0, Math.max(0, s), 0], [B, T, C]));
      }
      const x = tf.concat(taps, 2).reshape([B * T, v.k * C]);
      h = tf.relu(x.matMul(v.w.reshape([v.k * C, v.out])).add(v.b)).reshape([B, T, v.out]).mul(mask);
    }
    else {
      const [B, T, C] = h.shape;
      h = h.reshape([B * T, C]).matMul(v.w).add(v.b).reshape([B, T, v.out]);
    }
  }
  return h;
}

async function train() {
  await loadDataset();
  const tr = SAMPLES.filter((s) => !s.val), va = SAMPLES.filter((s) => s.val);
  log(`${tr.length} training bars, ${va.length} validation bars; backend ${tf.getBackend()}`);
  const vars = makeVars();
  const opt = tf.train.adam(0.002);
  const BATCH = 64, EPOCHS = 30;
  const V = batch(va);
  for (let ep = 0; ep < EPOCHS; ep++) {
    if (ep === 20) opt.learningRate = 0.0005;
    tf.util.shuffle(tr);
    let lossSum = 0, nb = 0;
    for (let i = 0; i + BATCH <= tr.length; i += BATCH) {
      const B = batch(tr.slice(i, i + BATCH));
      const loss = opt.minimize(() => {
        const logits = forward(vars, B.x, B.mask).add(B.pen);
        return tf.losses.softmaxCrossEntropy(B.y, logits, B.w);
      }, true);
      if (nb % 20 === 0) lossSum += (await loss.data())[0];
      loss.dispose();
      Object.values(B).forEach((t) => t.dispose());
      nb++;
      if (nb % 50 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    if (ep % 5 === 4 || ep === EPOCHS - 1) log(`epoch ${ep + 1}: loss ${(lossSum / Math.ceil(nb / 20)).toFixed(4)}, ${evaluate(vars, va, V)}`);
  }
  await save(vars);
  log('final ' + evaluate(vars, va, V, true));
}

// Share of labelled validation events whose decoded onset is right, by bar
// status, compared with the rules' onsets (feature 6 x L).
function evaluate(vars, va, V, detail = false) {
  const logits = tf.tidy(() => forward(vars, V.x, V.mask).arraySync());
  const tally = {};
  va.forEach((s, b) => {
    const flat = new Float32Array(s.T * RHYTHM_MAX);
    for (let t = 0; t < s.T; t++) flat.set(logits[b][t], t * RHYTHM_MAX);
    const on = decodeOnsets(flat, s.T, s.G);
    const k = (tally[s.status] ??= { n: 0, net: 0, rules: 0 });
    for (let t = 0; t < s.T; t++) {
      if (s.y[t] < 0) continue;
      k.n++;
      if (on && on[t] === s.y[t]) k.net++;
      const rule = Math.round(s.x[t * RHYTHM_F + 6] * (s.G / RHYTHM_GRID) * RHYTHM_GRID);
      if (rule === s.y[t]) k.rules++;
    }
  });
  const all = Object.values(tally).reduce((a, k) => ({ n: a.n + k.n, net: a.net + k.net, rules: a.rules + k.rules }), { n: 0, net: 0, rules: 0 });
  const pc = (a, n) => `${((100 * a) / n).toFixed(1)}%`;
  let s = `onsets right: net ${pc(all.net, all.n)}, rules ${pc(all.rules, all.n)} (${all.n} events)`;
  if (detail) for (const [k, v] of Object.entries(tally)) s += `\n  ${k.padEnd(10)} net ${pc(v.net, v.n)}  rules ${pc(v.rules, v.n)}  (${v.n})`;
  return s;
}

async function save(vars) {
  const b64 = (t) => {
    const u8 = new Uint8Array(t.dataSync().buffer);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const layers = vars.map((v) => ({ type: v.type, k: v.k, dilation: v.dilation, out: v.out, last: !!v.last, w: b64(v.w), b: b64(v.b) }));
  const json = JSON.stringify({ features: RHYTHM_F, grid: RHYTHM_GRID, classes: RHYTHM_MAX, layers });
  await fetch('/save/ml/model/rhythm-net.json', { method: 'POST', body: json });
  log(`saved ml/model/rhythm-net.json (${(json.length / 1024).toFixed(0)} KB)`);
  // The app's forward pass must give the same logits.
  const f32 = (s) => new Float32Array(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer);
  rhythmNet = { layers: layers.map((l) => ({ ...l, w: f32(l.w), b: f32(l.b) })) };
  const s = SAMPLES.find((q) => q.val && q.T > 5);
  const js = runRhythmNet(s.x, s.T);
  const B = batch([s]);
  const tfl = tf.tidy(() => forward(vars, B.x, B.mask).arraySync())[0];
  let d = 0;
  for (let t = 0; t < s.T; t++) for (let g = 0; g < RHYTHM_MAX; g++) d = Math.max(d, Math.abs(js[t * RHYTHM_MAX + g] - tfl[t][g]));
  log(`app.js forward pass vs TensorFlow.js: max difference ${d.toExponential(2)}`);
  rhythmNet = null;
}

const run = (f) => async () => {
  try { await f(); } catch (e) { log('ERROR', e.message); console.error(e); }
};
document.getElementById('build').onclick = run(buildDataset);
document.getElementById('train').onclick = run(train);
window.RHYTHM = { buildDataset, train, parseMusicXml };
