// Review the true position of a real recording (dev tool).
//
// Open http://localhost:8766/index.html?review=<name> (ml/serve.py, so Save
// can write), with <name> from ml/data/play/real/manifest.json. The PDF loads,
// the recording plays, and the caret shows where ml/play_real.py's alignment
// says the player is. Where it is wrong, click the place in the tab where the
// player is at that moment: that becomes a correction (the alignment's points
// within 1.5 s of it give way). Everything you have listened to counts as
// checked; Save writes ml/data/play/real/<name>.review.json
// ({ corrections: [[t, beat]], heard: [[t0, t1]] }), which play_real.py then
// uses as the truth (and only the heard parts are scored).
//
// Keys: Space play/pause, ←/→ 5 s back/on, Backspace undo the last correction.

(async () => {
  const name = new URLSearchParams(location.search).get('review');
  const base = 'ml/data/play/real/';
  const status = document.getElementById('listen-status');
  const json = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const label = await json(`${base}${name}.label.json`);
  if (!label) {
    status.textContent = `review: no ${base}${name}.label.json (run ml/play_real.py first)`;
    return;
  }
  const saved = (await json(`${base}${name}.review.json`)) || { corrections: [], heard: [] };
  const corrections = saved.corrections.map(([t, beat]) => ({ t, beat }));
  const heard = saved.heard.map((h) => h.slice());

  status.textContent = 'review: loading the PDF…';
  while (typeof loadPdf !== 'function' || typeof player === 'undefined') await new Promise((r) => setTimeout(r, 50));
  await loadPdf(new File([await (await fetch(label.pdf)).arrayBuffer()], label.pdf.split('/').pop()));

  // The alignment's (time, beat) points with the corrections in place.
  let knots = [];
  const rebuild = () => {
    const near = (t) => corrections.some((c) => Math.abs(c.t - t) < 1.5);
    knots = [...label.segments[0].filter(([t]) => !near(t)).map(([t, beat]) => ({ t, beat })), ...corrections].sort((a, b) => a.t - b.t);
  };
  rebuild();
  const beatAt = (t) => {
    if (t <= knots[0].t) return knots[0].beat;
    for (let k = 1; k < knots.length; k++) {
      if (knots[k].t >= t) {
        const a = knots[k - 1], b = knots[k];
        return a.beat + ((t - a.t) / Math.max(1e-6, b.t - a.t)) * (b.beat - a.beat);
      }
    }
    return knots[knots.length - 1].beat;
  };

  // Listened-to stretches: extended while the recording plays on.
  let lastT = null;
  const listen = (t, playing) => {
    if (!playing) return (lastT = null);
    const cur = heard[heard.length - 1];
    if (lastT !== null && cur && Math.abs(cur[1] - lastT) < 1e-6 && t >= lastT && t - lastT < 0.5) cur[1] = t;
    else heard.push([t, t]);
    lastT = t;
  };
  const heardSecs = () => {
    const iv = heard.map((h) => h.slice()).sort((a, b) => a[0] - b[0]);
    let total = 0, end = -Infinity;
    for (const [a, b] of iv) {
      if (b > end) total += b - Math.max(a, end);
      end = Math.max(end, b);
    }
    return total;
  };

  // Panel.
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:9;background:#fff;border:1px solid #888;border-radius:6px;padding:8px 10px;font:13px system-ui;box-shadow:0 2px 8px #0003;max-width:22em';
  panel.innerHTML = `<b>Review: ${name}</b><br>
    <button data-a="play">▶ Play</button> <button data-a="back">−5 s</button> <button data-a="on">+5 s</button>
    <select data-a="rate"><option>1</option><option>0.75</option><option>0.5</option></select>×
    <button data-a="undo">Undo</button> <button data-a="save">Save</button>
    <div data-a="info" style="margin-top:6px;color:#333"></div>
    <div style="margin-top:4px;color:#666;font-size:12px">Click in the tab where the player is to correct the caret. Space: play/pause, ←/→: 5 s.</div>`;
  document.body.appendChild(panel);
  const $ = (a) => panel.querySelector(`[data-a="${a}"]`);
  let dirty = false;
  let el = null; // the recording (an <audio> element), once playing

  const session = await player.review({
    url: `${base}${name}.wav`,
    beatAt,
    onClick: (beat, t) => {
      corrections.push({ t, beat });
      rebuild();
      dirty = true;
    },
    status: (t, beat) => {
      const paused = !el || el.paused;
      listen(t, !paused);
      $('info').textContent = `${t.toFixed(1)} s · beat ${beat.toFixed(1)} · ${corrections.length} correction(s) · ${Math.round(heardSecs())} s heard${dirty ? ' · unsaved' : ''}`;
      $('play').textContent = paused ? '▶ Play' : '❚❚ Pause';
      return 'Reviewing';
    },
  });
  if (!session) return;
  el = session.element;
  el.pause();

  const act = {
    play: () => (el.paused ? el.play() : el.pause()),
    back: () => (el.currentTime = Math.max(0, el.currentTime - 5)),
    on: () => (el.currentTime = Math.min(el.duration || Infinity, el.currentTime + 5)),
    undo: () => {
      corrections.pop();
      rebuild();
      dirty = true;
    },
    save: async () => {
      const body = JSON.stringify({ corrections: corrections.map((c) => [+c.t.toFixed(3), +c.beat.toFixed(3)]), heard: heard.map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)]) });
      const r = await fetch(`/save/${base}${name}.review.json`, { method: 'POST', body });
      dirty = !r.ok;
      if (!r.ok) alert(`Save failed (${r.status}): open this page from ml/serve.py`);
    },
  };
  panel.addEventListener('click', (e) => act[e.target.dataset.a]?.());
  $('rate').addEventListener('change', (e) => (el.playbackRate = Number(e.target.value)));
  window.addEventListener(
    'keydown',
    (e) => {
      const k = { Space: 'play', ArrowLeft: 'back', ArrowRight: 'on', Backspace: 'undo' }[e.code];
      if (!k || e.target.closest('input, select, textarea')) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // not the app's own Space (playback)
      act[k]();
    },
    true,
  );
  window.addEventListener('beforeunload', (e) => dirty && e.preventDefault());
})();
