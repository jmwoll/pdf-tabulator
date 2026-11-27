// Voice control: step through the tab rows hands-free.
//
// A toggle in the top bar marks one "current" tab row with a soft band and
// keeps it in view. Saying "next" / "down" moves to the next row (across
// pages), "previous" / "back" / "up" / "before" to the one before. "Page" or
// "next page" jumps to the first row of the next page, "previous page" /
// "page back" to the first row of the page before. The arrow keys (rows) and
// PageUp / PageDown (pages) do the same, so it works without a microphone.
//
// Speech comes from the Web Speech API (Chrome, Edge, Safari; not Firefox),
// run continuously with interim results so a command acts as soon as the word
// is recognised, not only after the utterance ends. With a guitar playing the
// recogniser hears a lot of noise and mangled words, so the command words have
// a few common mishearings ("text" for "next", "paige" for "page"), every
// alternative transcript is searched, the recogniser is biased towards the
// command words where the browser allows it, and it restarts quickly. Each
// utterance acts once per command it gained, and steps are at least STEP_GAP
// ms apart. "next" is acted on at once; if "page" follows in the same
// utterance the row step is taken back and replaced by the page jump.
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

  const STEP_GAP = 450; // ms between two commands
  // Command words and common mishearings: direction +1 / -1, or 'page'.
  const WORDS = {
    next: 1, text: 1, nex: 1, necks: 1, nest: 1, down: 1, town: 1, forward: 1, forwards: 1,
    previous: -1, previews: -1, prev: -1, back: -1, up: -1, before: -1, last: -1,
    page: 'page', paige: 'page', pages: 'page', paging: 'page',
  };
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  let score = null;
  let on = false;
  let current = 0; // index into score.tabs
  let rec = null, listening = false, restartTimer = 0;
  let consumed = new Map(); // result index -> { n, kind, before } of commands acted on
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

  // First row of the page `dir` pages away from the current row's page,
  // skipping pages without tab rows.
  function pageStep(dir) {
    if (!score?.tabs.length) return false;
    const tabs = score.tabs;
    const page = tabs[current].page;
    const i = dir > 0 ? tabs.findIndex((t) => t.page > page) : tabs.findIndex((t) => t.page === Math.max(...tabs.filter((u) => u.page < page).map((u) => u.page)));
    const next = i >= 0 ? i : dir > 0 ? current : tabs.findIndex((t) => t.page === page);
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

  // Commands in a transcript, in order: { kind: 'row' | 'page', dir }.
  // "next page" / "previous page" / "page back" are one page command; a bare
  // "page" means the next page.
  function commands(text) {
    const out = [];
    for (const w of text.toLowerCase().match(/[a-z]+/g) || []) {
      const v = WORDS[w];
      if (v === undefined) continue;
      const prev = out[out.length - 1];
      if (v === 'page') {
        if (prev?.kind === 'row' && !prev.joined) Object.assign(prev, { kind: 'page', joined: true });
        else out.push({ kind: 'page', dir: 1 });
      } else if (prev?.kind === 'page' && !prev.joined && v < 0) {
        Object.assign(prev, { dir: -1, joined: true }); // "page back"
      } else out.push({ kind: 'row', dir: v });
    }
    return out;
  }

  function act(c) {
    lastHeard = c.kind === 'page' ? (c.dir > 0 ? 'next page' : 'previous page') : c.dir > 0 ? 'next' : 'previous';
    if (c.kind === 'page') pageStep(c.dir);
    else step(c.dir);
    render();
  }

  // Act on a heard phrase: its last command wins. Returns the command taken
  // (null if none, or if it came too soon after the last one).
  function command(text, { force = false } = {}) {
    const c = commands(text).pop();
    if (!c) return null;
    const now = performance.now();
    if (!force && now - lastStep < STEP_GAP) return null;
    lastStep = now;
    act(c);
    return c;
  }

  // The alternative transcript with the most commands in it.
  function bestCommands(result) {
    let best = [];
    for (let k = 0; k < result.length; k++) {
      const cs = commands(result[k].transcript);
      if (cs.length > best.length) best = cs;
    }
    return best;
  }

  // Speech results: each result is one utterance, growing while interim. Act
  // only on commands it gained since we last looked, so the interim and final
  // versions of one "next" move one row, not two. When "next" already moved a
  // row and the utterance turns out to be "next page", undo the row step and
  // jump the page instead.
  function onResult(e) {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const cs = bestCommands(e.results[i]);
      const seen = consumed.get(i) || { n: 0, idx: -1, kind: null, before: current };
      if (seen.kind === 'row' && cs[seen.idx]?.kind === 'page') {
        current = seen.before;
        lastStep = performance.now();
        act(cs[seen.idx]);
        seen.kind = 'page';
      }
      if (cs.length > seen.n) {
        const now = performance.now();
        if (now - lastStep >= STEP_GAP) {
          lastStep = now;
          Object.assign(seen, { idx: cs.length - 1, kind: cs[cs.length - 1].kind, before: current });
          act(cs[cs.length - 1]);
        }
        seen.n = cs.length;
      }
      consumed.set(i, seen);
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
    rec.maxAlternatives = 5;
    rec.lang = 'en-US';
    bias(rec);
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
      } else if (e.error === 'phrases-not-supported') {
        noPhrases = rebuild = true; // retried without biasing on restart
      } // 'no-speech' and 'aborted' just restart
      render();
    };
    // The recogniser stops after silence or a while of listening: restart it.
    rec.onend = () => {
      listening = false;
      render();
      if (on && rec) restartTimer = setTimeout(() => on && rec && (rebuild ? ((rebuild = false), listen()) : start()), 50);
    };
    start();
  }

  // Nudge the recogniser towards the command words: phrase biasing where the
  // browser has it (recent Chrome), else a grammar (mostly ignored, harmless).
  let noPhrases = false, rebuild = false;
  function bias(r) {
    const words = ['next', 'previous', 'page', 'next page', 'previous page', 'down', 'up', 'back', 'before'];
    try {
      if (!noPhrases && 'phrases' in r && window.SpeechRecognitionPhrase) {
        r.phrases = words.map((w) => new SpeechRecognitionPhrase(w, 5));
        return;
      }
    } catch {}
    try {
      const Grammars = window.SpeechGrammarList || window.webkitSpeechGrammarList;
      if (Grammars) {
        const g = new Grammars();
        g.addFromString(`#JSGF V1.0; grammar cmd; public <cmd> = ${words.join(' | ')} ;`, 1);
        r.grammars = g;
      }
    } catch {}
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
    const c = { ArrowDown: ['row', 1], ArrowUp: ['row', -1], PageDown: ['page', 1], PageUp: ['page', -1] }[e.key];
    if (!c) return;
    e.preventDefault();
    act({ kind: c[0], dir: c[1] });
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
    pageStep,
    command, // for testing: voiceNav.command('next page', { force: true })
    onResult, // for testing with fake recognition events
    info: () => ({ on, listening, current, rows: score?.tabs.length ?? 0, lastHeard, note, supported: !!Recognition }),
  };
}
