// Rhythm training data: what the pipeline sees per bar, paired with the
// true onsets. Loaded by ml/extract.html, which ml/rhythm_extract.py opens
// headless for one piece at a time.
//
// 1. The piece goes through the full pipeline (rhythm net off), so the
//    features are exactly what the app will see.
// 2. Its reference gives the true onsets per measure: MusicXML (PDMX) or the
//    JSON ml/gen_pieces.py writes (bar and onset of every note).
// 3. The pipeline's bars (page order) are aligned with the measures by their
//    fret numbers; inside an aligned bar each fret number is matched to a
//    reference note with the same string and fret, in order. An event's
//    target is its notes' onset on the 1/12-beat grid (-1 = unknown).

const TMAX = 48;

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

// Generated LilyPond piece -> the same measures as parseMusicXml.
function lilyMeasures(meta) {
  const L = meta.meter_len / 4, measures = [];
  for (const [, n] of Object.entries(meta.notes)) {
    const [string, fret, bar, pos] = n;
    if (bar === undefined || pos < 0 || fret < 0) continue; // grace notes, dead notes
    while (measures.length <= bar) measures.push({ L, len: L, notes: [] });
    const key = `${pos}|${string}|${fret}`;
    if (!measures[bar].notes.some((m) => m.key === key)) measures[bar].notes.push({ key, onset: pos / 4, string, fret });
  }
  return measures;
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

// One piece -> { bars: [{ T, G, status, x: [T*F], y: [T] }], stats }.
async function extractPiece(dir, pdf, ref) {
  rhythmNet = null;
  const text = await fetch(dir + ref).then((r) => r.text());
  const measures = ref.endsWith('.json') ? lilyMeasures(JSON.parse(text)) : parseMusicXml(text);
  await loadPdf(new File([await fetch(dir + pdf).then((r) => r.arrayBuffer())], pdf));
  const P = pipelineBars();
  const pairs = alignBars(P, measures);
  const bars = [];
  for (const [i, j] of pairs) {
    const pb = P[i];
    const T = pb.events.length, G = Math.round(pb.b.length * RHYTHM_GRID);
    if (!T || T > TMAX || G > RHYTHM_MAX) continue;
    const y = targets(pb, measures[j]);
    if (!y || y.filter((v) => v >= 0).length < 0.7 * T) continue;
    bars.push({ T, G, status: pb.b.status, x: Array.from(rhythmFeatures(pb.tab, pb.b, pb.events)), y });
  }
  return { bars, stats: { measures: measures.length, bars: P.length, aligned: pairs.length, kept: bars.length } };
}
