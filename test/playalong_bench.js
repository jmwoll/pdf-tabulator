// Play-along test bench (load in the app page's console):
//   await import('/test/playalong_bench.js?' + Date.now()).then(m => m.run())
// Renders example_tabs/ode_to_joy.pdf as a plucked-string take (♩ = 100, the
// score's beat 0 at 0 s), runs the follower on it in several variants and
// reports how far the caret is from the true position (in beats).

const SR = 44100;
const SPB = 0.6; // the rendered take: ♩ = 100, beat 0 at 0 s

export async function load() {
  await loadPdf(new File([await (await fetch('/example_tabs/ode_to_joy.pdf')).arrayBuffer()], 'ode_to_joy.pdf'));
  return render(lastScore.performance);
}

// A take of the score's notes: plucked strings (Karplus-Strong, like the app's
// player), each held for its notated duration, with a fixed random seed so
// every run hears the same take.
export function render(notes, spb = SPB) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const end = Math.max(...notes.map((n) => (n.onset + n.duration) * spb)) + 1.5;
  const x = new Float32Array(Math.ceil(end * SR));
  for (const n of notes) {
    const period = Math.max(2, Math.round(SR / (440 * 2 ** ((n.midi - 69) / 12))));
    const len = Math.floor((Math.max(n.duration * spb, 0.12) + 0.08) * SR);
    const y = new Float32Array(len);
    for (let i = 0; i < Math.min(period, len); i++) y[i] = rnd();
    for (let i = 1; i < Math.min(period, len); i++) y[i] = 0.5 * (y[i] + y[i - 1]);
    for (let i = period; i < len; i++) y[i] = 0.996 * 0.5 * (y[i - period] + y[i - period + 1]);
    const at = Math.round(n.onset * spb * SR), fade = Math.floor(0.08 * SR);
    for (let i = 0; i < len && at + i < x.length; i++) x[at + i] += 0.3 * y[i] * Math.min(1, (len - i) / fade);
  }
  return x;
}

const asBuf = (x) => ({ sampleRate: SR, numberOfChannels: 1, getChannelData: () => x, duration: x.length / SR });

// Overlap-add time stretch (keeps pitch). rateAt(inputSeconds) = speed.
export function stretch(x, rateAt) {
  const W = 2048, H = 512;
  const win = Float32Array.from({ length: W }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / W));
  const out = new Float32Array(Math.ceil(x.length * 3)), norm = new Float32Array(out.length);
  let inPos = 0, outPos = 0;
  const map = [];
  while (inPos + W < x.length && outPos + W < out.length) {
    for (let i = 0; i < W; i++) {
      out[outPos + i] += x[Math.floor(inPos) + i] * win[i];
      norm[outPos + i] += win[i];
    }
    map.push([outPos / SR, inPos / SR]);
    inPos += H * rateAt(inPos / SR);
    outPos += H;
  }
  for (let i = 0; i < outPos; i++) out[i] = norm[i] > 1e-3 ? out[i] / norm[i] : 0;
  const timeAt = (t) => {
    const i = map.findIndex((m) => m[0] > t);
    if (i <= 0) return i === 0 ? 0 : map[map.length - 1][1];
    const [a0, b0] = map[i - 1], [a1, b1] = map[i];
    return b0 + ((t - a0) / (a1 - a0)) * (b1 - b0);
  };
  return { y: out.slice(0, outPos), timeAt };
}

export function resample(x, r) {
  const y = new Float32Array(Math.floor(x.length / r));
  for (let i = 0; i < y.length; i++) {
    const p = i * r, k = Math.floor(p), f = p - k;
    y[i] = (x[k] || 0) * (1 - f) + (x[k + 1] || 0) * f;
  }
  return y;
}

// inTimeAt(t): time in the original recording that time t of x corresponds to.
export function evaluate(x, inTimeAt, opts = { bpm: 100 }) {
  const { events, follower, trace } = followOffline(lastScore, asBuf(x), opts);
  const endBeat = events[events.length - 1].beat;
  let sum = 0, n = 0, max = 0, bias = 0;
  for (const p of trace) {
    const truth = inTimeAt(p.t) / SPB;
    if (truth < 0.3 || truth > endBeat) continue;
    const e = p.beat - truth;
    sum += Math.abs(e);
    bias += e;
    max = Math.max(max, Math.abs(e));
    n++;
  }
  return {
    matched: `${follower.state.matches.length}/${events.length}`,
    onsets: follower.state.onsets.length,
    bpm: +(60 / follower.state.spb).toFixed(1),
    meanErr: +(sum / n).toFixed(3),
    bias: +(bias / n).toFixed(3),
    maxErr: +max.toFixed(2),
  };
}

export async function run() {
  const x = await load();
  const R = {};
  R.original = evaluate(x, (t) => t);
  for (const sp of [0.7, 0.85, 1.2]) {
    const s = stretch(x, () => sp);
    R['speed ' + sp] = evaluate(s.y, s.timeAt);
  }
  for (const r of [1.03, 0.97]) R['pitch ' + r] = evaluate(resample(x, r), (t) => t * r);
  for (const [name, level] of [['noise (room, ~14 dB SNR)', 0.008], ['noise (loud, ~3 dB SNR)', 0.03]]) {
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    R[name] = evaluate(x.map((v) => v + rnd() * level), (t) => t);
  }
  {
    const s = stretch(x, (t) => 1 - 0.25 * Math.min(1, t / 38.4));
    R['slowing down'] = evaluate(s.y, s.timeAt);
  }
  {
    const s = stretch(x, (t) => 0.9 + 0.2 * Math.sin(t / 3));
    R['wobbly tempo'] = evaluate(s.y, s.timeAt);
  }
  {
    // Player mistakes on 8 notes spread over the piece (not the first one).
    const beats = playAlongEvents(lastScore).map((e) => e.beat);
    const picked = [5, 12, 20, 27, 33, 41, 48, 55];
    const span = (k) => [Math.floor(beats[k] * SPB * SR), Math.floor(beats[k + 1] * SPB * SR)];
    const missed = x.slice();
    for (const k of picked) {
      const [a, b] = span(k);
      for (let i = a; i < b; i++) missed[i] *= 0.05; // note (nearly) not played
    }
    R['8 missed notes'] = evaluate(missed, (t) => t);
    const wrong = x.slice();
    for (const k of picked) {
      const [a, b] = span(k);
      const r = 2 ** (1 / 12); // a semitone up: read faster from the note's start
      for (let i = a; i < b; i++) {
        const p = a + (i - a) * r, j = Math.floor(p), f = p - j;
        wrong[i] = (x[j] || 0) * (1 - f) + (x[j + 1] || 0) * f;
      }
    }
    R['8 wrong notes (+1 semitone)'] = evaluate(wrong, (t) => t);
  }
  {
    // Starting the follower with a wrong tempo guess.
    R['guess 60 bpm'] = evaluate(x, (t) => t, { bpm: 60 });
    R['guess 140 bpm'] = evaluate(x, (t) => t, { bpm: 140 });
  }
  console.table(R);
  return R;
}
