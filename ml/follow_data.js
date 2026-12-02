// Play-along data, headless (ml/follow.html, driven by ml/play_bench.py).
//
// dumpScore(pdf): the score as the app extracts it, as the play-along sees it
//   (repeats played out): notes [onset beat, duration beats, midi, string, fret],
//   bars [start beat, length beats] in playing order.
// followTake(pdf, wav, options): runs the app's follower (createFollower, via
//   followOffline, or followOfflineNet with options.net) on a recorded or
//   rendered take and returns the caret trace.

async function openPdf(url) {
  if (openPdf.url === url) return lastScore;
  lastScore = null;
  await loadPdf(new File([await (await fetch(url)).arrayBuffer()], url.split('/').pop()));
  openPdf.url = url;
  return lastScore;
}

async function dumpScore(url) {
  const s = await openPdf(url);
  if (!s || !s.performance || !s.performance.length) return null;
  return {
    beatsPerBar: s.beatsPerBar || 4,
    playedBeats: s.playedBeats,
    bars: s.timeline.map((b) => [b.start, b.length]),
    notes: s.performance.map((n) => [n.onset, n.duration, n.midi, n.note?.string ?? 0, n.note?.fret ?? -1]),
    events: playAlongEvents(s).length,
  };
}

async function followTake(pdfUrl, wavUrl, options = {}) {
  const s = await openPdf(pdfUrl);
  const ac = new OfflineAudioContext(1, 1, 44100);
  const buf = await ac.decodeAudioData(await (await fetch(wavUrl)).arrayBuffer());
  const t0 = performance.now();
  // options.net: with the onset net (options.model: another .onnx file).
  const r = options.net ? await followOfflineNet(s, buf, options) : followOffline(s, buf, options);
  const st = r.follower.state;
  return {
    t: r.trace.map((p) => Math.round(p.t * 1e4) / 1e4),
    beat: r.trace.map((p) => Math.round(p.beat * 1e3) / 1e3),
    events: r.events.length,
    shift: st.shift,
    bpm: 60 / st.spb,
    onsets: st.onsets.length,
    matches: st.matches.length,
    started: st.started,
    onsetTimes: st.onsets.map((o) => Math.round(o.t * 1e3) / 1e3),
    matchTimes: st.matches.map((m) => Math.round(m.t * 1e3) / 1e3),
    ms: performance.now() - t0,
  };
}
