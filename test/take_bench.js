// Play-along check on real takes: recordings of someone playing along with a
// PDF. The takes are not in the repository; list your own in test/takes.json
// (gitignored), e.g.
//   [{ "pdf": "/test/my_tab.pdf", "wav": "/test/my_take.wav", "shift": -1, "bpm": 85 }]
// with the tuning shift in semitones (-1: E♭ tuning, sounding a semitone below
// the score) and the tempo it was played at. In the app page's console:
//   await import('/test/take_bench.js?' + Date.now()).then(m => m.run())
//
// Ground truth: all onsets aligned with the score offline (dynamic
// programming over the whole take, the tuning given), which a live follower
// can't do. The live follower's caret is then compared with it.

const pm = (newSal, sal, midis, shift) => {
  let max = 1e-9, maxNew = 1e-9;
  for (let m = 28; m < 100; m++) { max = Math.max(max, sal[m]); maxNew = Math.max(maxNew, newSal[m]); }
  let sum = 0;
  for (const m0 of midis) {
    const m = m0 + shift;
    const v = (k) => (k >= 0 && k < 128 ? Math.max(newSal[k] / maxNew, (0.35 * sal[k]) / max) : 0);
    sum += Math.min(1, Math.max(v(m), 0.5 * v(m - 12), 0.5 * v(m + 12)) * 1.5);
  }
  return sum / midis.length;
};

export async function takes() {
  const r = await fetch('/test/takes.json', { cache: 'no-store' });
  if (!r.ok) throw new Error('test/takes.json not found: list your takes there (see the top of test/take_bench.js)');
  return r.json();
}

export async function load(pdf, wav) {
  await loadPdf(new File([await (await fetch(pdf)).arrayBuffer()], pdf.split('/').pop()));
  const ac = new OfflineAudioContext(1, 1, 44100);
  return ac.decodeAudioData(await (await fetch(wav)).arrayBuffer());
}

export function groundTruth(onsets, events, shift) {
  const O = onsets.filter((o) => o.newSal && o.t > 0.25), E = events;
  const n = O.length, m = E.length;
  const P = O.map((o) => E.map((e) => pm(o.newSal, o.sal, e.midis, shift)));
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(-1e9));
  const bk = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
  dp[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (!i && !j) continue;
    let best = -1e9, b = 0;
    if (i && j && dp[i - 1][j - 1] + P[i - 1][j - 1] - 0.45 > best) { best = dp[i - 1][j - 1] + P[i - 1][j - 1] - 0.45; b = 1; }
    if (i && dp[i - 1][j] - 0.15 > best) { best = dp[i - 1][j] - 0.15; b = 2; }
    if (j && dp[i][j - 1] - 0.35 > best) { best = dp[i][j - 1] - 0.35; b = 3; }
    dp[i][j] = best; bk[i][j] = b;
  }
  let bj = 0;
  for (let j = 0; j <= m; j++) if (dp[n][j] > dp[n][bj]) bj = j;
  const path = [];
  for (let i = n, j = bj; i > 0 || j > 0; ) {
    const b = bk[i][j];
    if (b === 1) { path.push({ t: O[i - 1].t, beat: E[j - 1].beat }); i--; j--; } else if (b === 2) i--; else j--;
  }
  return path.reverse();
}

// beat at time t, interpolated between ground-truth points
const interp = (gt, t) => {
  if (t <= gt[0].t) return gt[0].beat;
  for (let k = 1; k < gt.length; k++) if (gt[k].t >= t) {
    const a = gt[k - 1], b = gt[k];
    return a.beat + ((t - a.t) / (b.t - a.t)) * (b.beat - a.beat);
  }
  return gt[gt.length - 1].beat;
};

let GT = null;
// One take (by its index in test/takes.json), in detail.
export async function run({ take: k = 0, bpm = 100 } = {}) {
  const tk = (await takes())[k];
  const shift = tk.shift ?? 0;
  const take = await load(tk.pdf, tk.wav);
  const r = followOffline(lastScore, take, { bpm });
  GT = GT?.k === k ? GT : Object.assign(groundTruth(r.follower.state.onsets, r.events, shift), { k });
  const t0 = GT[0].t, t1 = GT[GT.length - 1].t;
  let sum = 0, n = 0, max = 0, bias = 0, within1 = 0;
  const worst = [];
  for (const p of r.trace) {
    if (p.t < t0 + 0.3 || p.t > t1) continue;
    const e = p.beat - interp(GT, p.t);
    sum += Math.abs(e); bias += e; n++;
    if (Math.abs(e) <= 1) within1++;
    if (Math.abs(e) > max) max = Math.abs(e);
  }
  let back = 0;
  for (let k = 1; k < r.trace.length; k++) if (r.trace[k].beat < r.trace[k - 1].beat - 0.25) back++;
  for (let t = Math.ceil(t0); t < t1; t += 5) {
    const p = r.trace.find((q) => q.t >= t);
    worst.push(`${t}s: caret ${p.beat.toFixed(1)} / true ${interp(GT, t).toFixed(1)}`);
  }
  const st = r.follower.state;
  const res = {
    start: st.matches[0]?.t.toFixed(2) + ' s (true ' + t0.toFixed(2) + ')',
    shift: st.shift,
    matched: `${st.matches.length}/${st.onsets.length}`,
    bpm: +(60 / st.spb).toFixed(1),
    meanErr: +(sum / n).toFixed(2),
    bias: +(bias / n).toFixed(2),
    maxErr: +max.toFixed(1),
    within1beat: `${Math.round((100 * within1) / n)}%`,
    backJumps: back,
  };
  console.table(res);
  console.log(worst.join('\n'));
  return { ...res, timeline: worst.join('\n') };
}

// All takes in test/takes.json, each with the tempo it was played at and its
// tuning shift. In the console:
//   await import('/test/take_bench.js?' + Date.now()).then(m => m.compare([{}, { BACK: 0 }]))
// Each config is a `tune` object (follower settings). Per take: mean error
// (beats) / share within 1 beat / max error | backward travel of the caret
// (beats) / jumps (more than 1.5 beats moved within 0.25 s).
export async function compare(tunes = [{}], list) {
  list ??= await takes();
  const rows = tunes.map((t) => JSON.stringify(t).padEnd(24));
  for (const tk of list) {
    const take = await load(tk.pdf, tk.wav);
    let gt = null;
    tunes.forEach((tune, i) => {
      const r = followOffline(lastScore, take, { bpm: tk.bpm, tune });
      gt ??= groundTruth(r.follower.state.onsets, r.events, tk.shift);
      const t0 = gt[0].t, t1 = gt[gt.length - 1].t;
      let sum = 0, n = 0, max = 0, w1 = 0;
      for (const p of r.trace) {
        if (p.t < t0 + 0.3 || p.t > t1) continue;
        const e = Math.abs(p.beat - interp(gt, p.t));
        sum += e; n++; if (e <= 1) w1++; max = Math.max(max, e);
      }
      let back = 0, jumps = 0;
      for (let k = 1, j = 0; k < r.trace.length; k++) {
        back += Math.max(0, r.trace[k - 1].beat - r.trace[k].beat);
        while (r.trace[k].t - r.trace[j].t > 0.25) j++;
        if (Math.abs(r.trace[k].beat - r.trace[j].beat) > 1.5) { jumps++; j = k; }
      }
      rows[i] += `  ${tk.pdf.split('/').pop().slice(0, 8)} ${(sum / n).toFixed(2)}/${Math.round((100 * w1) / n)}%/${max.toFixed(1)} | back ${back.toFixed(1)} jumps ${jumps}`;
    });
  }
  return rows.join('\n');
}
