// Voice control: step through the tab rows hands-free.
//
// A toggle in the top bar marks one "current" tab row with a soft band and
// keeps it in view. Saying "next" / "down" moves to the next row (across
// pages), "previous" / "back" / "up" / "before" to the one before. The arrow
// keys and PageUp / PageDown do the same, so it works without a microphone.
//
// Speech comes from the Web Speech API (Chrome, Edge, Safari; not Firefox),
// run continuously with interim results so a command acts as soon as the word
// is recognised, not only after the utterance ends. With a guitar playing the
// recogniser hears a lot of noise and partial words, so only whole command
// words count, each recognised utterance moves at most one step per word it
// gained, and steps are at least STEP_GAP ms apart.
//
// It is independent of the player and play-along: it only reads the score
// (rows and their staff lines) that loadPdf announces with 'scoreloaded'.

const voiceNav = createVoiceNav();

function createVoiceNav() {
  const ui = {
    button: document.getElementById('voice'),
    status: document.getElementById('voice-status'),
  };
  if (!ui.button) return null;

  const STEP_GAP = 700; // ms: one utterance ("next") moves one row
  const WORDS = {
    next: 1, down: 1, forward: 1,
    previous: -1, prev: -1, back: -1, up: -1, before: -1,
  };
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  let score = null;
  let on = false;
  let current = 0; // index into score.tabs
  let rec = null, listening = false, restartTimer = 0;
  let consumed = new Map(); // result index -> command words already acted on
  let lastStep = 0, lastHeard = '', note = '';

  const band = document.createElement('div');
  band.className = 'voice-row';

  // ---- Rows and the highlight ------------------------------------------------

  // A row is a TAB staff plus the notation staff above it, if any.
  const rowBox = (tab) => {
    const top = tab.notation ? tab.notation.lines[0] - 2 * tab.notation.spacing : tab.lines[0] - tab.spacing;
    const bottom = tab.lines[tab.lines.length - 1] + tab.spacing;
    const x0 = Math.min(tab.x0, tab.notation?.x0 ?? Infinity) - tab.spacing;
    const x1 = Math.max(tab.x1, tab.notation?.x1 ?? -Infinity) + tab.spacing;
    return { x0, x1, top, bottom };
  };

  function show(scroll) {
    const tab = score?.tabs[current];
    if (!on || !tab) return band.remove();
    const page = score.pages[tab.page];
    const b = rowBox(tab);
    band.style.left = `${(Math.max(0, b.x0) / page.w) * 100}%`;
    band.style.width = `${((Math.min(page.w, b.x1) - Math.max(0, b.x0)) / page.w) * 100}%`;
    band.style.top = `${(b.top / page.h) * 100}%`;
    band.style.height = `${((b.bottom - b.top) / page.h) * 100}%`;
    if (band.parentNode !== page.pageEl) page.pageEl.appendChild(band);
    if (scroll) {
      // Just below the sticky header, with a little air.
      const r = page.pageEl.getBoundingClientRect();
      const y = window.scrollY + r.top + (b.top / page.h) * r.height;
      const header = document.querySelector('header')?.offsetHeight || 0;
      window.scrollTo({ top: Math.max(0, y - header - 24), behavior: 'smooth' });
    }
  }

  function step(delta) {
    if (!score?.tabs.length) return false;
    const next = Math.min(score.tabs.length - 1, Math.max(0, current + delta));
    const moved = next !== current;
    current = next;
    show(true);
    return moved;
  }

  // The row nearest the top of the visible area: where to start when turned on.
  function visibleRow() {
    const header = document.querySelector('header')?.offsetHeight || 0;
    let best = 0, bestD = Infinity;
    score.tabs.forEach((tab, i) => {
      const page = score.pages[tab.page];
      const r = page.pageEl.getBoundingClientRect();
      const y = r.top + (rowBox(tab).top / page.h) * r.height;
      const d = y >= header - 8 ? y - header : 4 * (header - y); // prefer rows fully in view
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  // ---- Commands ----------------------------------------------------------------

  // Command words in a transcript, in order.
  const commandWords = (text) => (text.toLowerCase().match(/[a-z]+/g) || []).filter((w) => w in WORDS);

  // Act on a heard phrase: its last command word wins. Returns the step taken
  // (0 if none, or if it came too soon after the last one).
  function command(text, { force = false } = {}) {
    const word = commandWords(text).pop();
    if (!word) return 0;
    const now = performance.now();
    if (!force && now - lastStep < STEP_GAP) return 0;
    lastStep = now;
    lastHeard = word;
    step(WORDS[word]);
    render();
    return WORDS[word];
  }

  // Speech results: each result is one utterance, growing while interim. Act
  // only on command words it gained since we last looked, so the interim and
  // final versions of one "next" move one row, not two.
  function onResult(e) {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const words = commandWords(e.results[i][0].transcript);
      const seen = consumed.get(i) || 0;
      if (words.length <= seen) continue;
      consumed.set(i, words.length);
      command(words.slice(seen).join(' '));
    }
  }

  // ---- Speech recognition -------------------------------------------------------

  function listen() {
    if (!Recognition) {
      note = 'No speech recognition in this browser (Firefox has none) — use ↑/↓ or PageUp/PageDown, or try Chrome, Edge or Safari';
      return render();
    }
    rec = new Recognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = 'en-US';
    rec.onstart = () => {
      listening = true;
      consumed = new Map();
      note = '';
      render();
    };
    rec.onresult = onResult;
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        note = 'Microphone access denied — use ↑/↓ or PageUp/PageDown';
        rec = null;
      } else if (e.error === 'network') {
        note = 'Speech recognition needs a network connection';
      } else if (e.error === 'audio-capture') {
        note = 'No microphone found';
      } // 'no-speech' and 'aborted' just restart
      render();
    };
    // The recogniser stops after silence or a while of listening: restart it.
    rec.onend = () => {
      listening = false;
      render();
      if (on && rec) restartTimer = setTimeout(() => on && rec && start(), 250);
    };
    start();
  }

  function start() {
    try {
      rec.start();
    } catch {
      // Already started; fine.
    }
  }

  function quiet() {
    clearTimeout(restartTimer);
    if (rec) {
      const r = rec;
      rec = null;
      r.onend = null;
      r.abort();
    }
    listening = false;
  }

  // ---- UI ------------------------------------------------------------------------

  function render() {
    ui.button.classList.toggle('on', on);
    ui.button.setAttribute('aria-pressed', String(on));
    ui.status.hidden = !on;
    if (!on) return;
    const pos = score?.tabs.length ? `line ${current + 1}/${score.tabs.length}` : 'no tab lines';
    const parts = [pos];
    if (note) parts.push(note);
    else parts.push(listening ? 'listening' : Recognition ? 'starting…' : '');
    if (lastHeard) parts.push(`heard “${lastHeard}”`);
    ui.status.classList.toggle('listening', listening && !note);
    ui.status.textContent = parts.filter(Boolean).join(' · ');
  }

  function toggle(want = !on) {
    if (want === on) return;
    on = want;
    if (on) {
      lastHeard = '';
      note = '';
      if (score?.tabs.length) current = visibleRow();
      show(true);
      listen();
    } else {
      quiet();
      band.remove();
    }
    render();
  }

  ui.button.addEventListener('click', () => toggle());
  window.addEventListener('keydown', (e) => {
    if (!on || e.altKey || e.ctrlKey || e.metaKey || e.target.closest?.('input, textarea, select')) return;
    const delta = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key];
    if (!delta) return;
    e.preventDefault();
    step(delta);
    render();
  });
  window.addEventListener('scoreloaded', (e) => {
    score = e.detail;
    current = 0;
    if (on) show(true);
    render();
  });

  return {
    toggle,
    step,
    command, // for testing: voiceNav.command('next', { force: true })
    info: () => ({ on, listening, current, rows: score?.tabs.length ?? 0, lastHeard, note, supported: !!Recognition }),
  };
}
