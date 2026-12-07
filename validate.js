// PDF-to-MIDI check: run every test PDF through the pipeline and compare the
// exported MIDI with a reference MIDI of the same piece.

const DIR = 'test/pdf_to_midi/';
const PAIRS = [
  { midi: 'AshokanFarewell.mid', pdfs: ['AshokanFarewell.pdf'] },
  { midi: 'StrawberryFieldsForever.mid', pdfs: ['StrawberryFields.pdf', 'StrawberryFieldsForever_2.pdf', 'StrawberryFieldsForever_3.pdf'] },
  { midi: 'aint_misbehavin.mid', pdfs: ['aint_misbehavin.pdf', 'aint_misbehavin_2.pdf', 'aint_misbehavin_3.pdf'] },
  { midi: 'chromablues.mid', pdfs: ['chromablues.pdf'] },
  { midi: 'cpoho.mid', pdfs: ['cpoho.pdf'] },
  { midi: 'dblues.mid', pdfs: ['dblues.pdf'] },
  { midi: 'etude1.mid', pdfs: ['etude1.pdf'] },
  // Public-domain examples kept in the repo (see example_tabs/README.md),
  // each a PDF and MIDI built from the same LilyPond source.
  ...[
    'ode_to_joy', 'greensleeves', 'amazing_grace', 'fur_elise', 'minuet_in_g',
    'twinkle_twinkle', 'jingle_bells', 'silent_night', 'when_the_saints', 'brahms_lullaby',
    'frere_jacques', 'yankee_doodle', 'mountain_king', 'eine_kleine_nachtmusik', 'deck_the_halls',
    'we_wish_you', 'joy_to_the_world', 'row_your_boat', 'mary_had_a_little_lamb', 'london_bridge',
    'happy_birthday', 'twinkle_twinkle_jazz', 'ode_to_joy_ver2',
    'bourree_e_minor', 'lagrima', 'romanza', 'gymnopedie_1', 'air_on_the_g_string',
  ].map((name) => ({ dir: 'example_tabs/', midi: `${name}.mid`, pdfs: [`${name}.pdf`] })),
];

const RHYTHM_TOLERANCE = 0.05; // beats
const DURATION_TOLERANCE = 0.1; // beats
const VAL = {}; // per-PDF details, for poking at in the console

// ---------------------------------------------------------------------------
// Reading MIDI files: all note on/off pairs of all tracks, in beats.

function parseMidi(bytes) {
  const b = new Uint8Array(bytes);
  const u32 = (i) => (b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3];
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  if (String.fromCharCode(...b.slice(0, 4)) !== 'MThd') throw new Error('not a MIDI file');
  const tracks = u16(10), division = u16(12);
  const notes = [];
  let i = 8 + u32(4);
  for (let k = 0; k < tracks; k++) {
    const end = i + 8 + u32(i + 4);
    let j = i + 8, tick = 0, status = 0;
    const open = new Map();
    const vlq = () => {
      let v = 0, c;
      do { c = b[j++]; v = (v << 7) | (c & 0x7f); } while (c & 0x80);
      return v;
    };
    while (j < end) {
      tick += vlq();
      // (Read the length first: `j += vlq()` would use j from before vlq moved it.)
      if (b[j] === 0xff) { j += 2; const len = vlq(); j += len; continue; }
      if (b[j] === 0xf0 || b[j] === 0xf7) { j++; const len = vlq(); j += len; continue; }
      if (b[j] & 0x80) status = b[j++];
      const type = status & 0xf0, ch = status & 0x0f;
      const d1 = b[j], d2 = b[j + 1];
      j += type === 0xc0 || type === 0xd0 ? 1 : 2;
      const key = ch * 128 + d1;
      if (type === 0x90 && d2 > 0) open.set(key, tick);
      else if ((type === 0x80 || type === 0x90) && open.has(key)) {
        const start = open.get(key);
        open.delete(key);
        if (ch !== 9) notes.push({ onset: start / division, duration: (tick - start) / division, midi: d1, ch });
      }
    }
    i = end;
  }
  return notes.sort((a, c) => a.onset - c.onset || a.midi - c.midi);
}

// ---------------------------------------------------------------------------
// Comparing two note lists.
//
// Notes are grouped into events (same onset). The two event sequences are
// aligned with dynamic programming, scoring each pair of events by how many
// pitches they share, so missing or extra notes, repeats played only in one of
// them, and different start times don't throw the comparison off. All
// transpositions -12..12 are tried (a capo shifts every pitch), and the best
// one is kept.

function toEvents(notes) {
  const events = [];
  for (const n of notes) {
    const t = Math.round(n.onset * 48) / 48;
    const last = events[events.length - 1];
    if (last && last.t === t) last.notes.push(n);
    else events.push({ t, notes: [n] });
  }
  return events;
}

// Local alignment: every skipped event costs a little, so the matches form one
// compact stretch (a reference that covers only the first bars must not pick
// its notes from all over the piece), while skipping a whole repeated section
// is still cheaper than losing its notes.
const GAP = 0.1;

function align(R, O, shift) {
  const n = R.length, m = O.length;
  const shared = (r, o) => {
    let c = 0;
    for (const a of r.notes) if (o.notes.some((b) => b.midi + shift === a.midi)) c++;
    return c;
  };
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  let best = 0, bi = 0, bj = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = shared(R[i - 1], O[j - 1]);
      const v = Math.max(0, dp[i - 1][j] - GAP, dp[i][j - 1] - GAP, s ? dp[i - 1][j - 1] + s : -Infinity);
      dp[i][j] = v;
      if (v > best) { best = v; bi = i; bj = j; }
    }
  }
  const pairs = [];
  for (let i = bi, j = bj; i > 0 && j > 0 && dp[i][j] > 0; ) {
    const s = shared(R[i - 1], O[j - 1]);
    if (s && Math.abs(dp[i][j] - (dp[i - 1][j - 1] + s)) < 1e-9) { pairs.push([i - 1, j - 1]); i--; j--; }
    else if (Math.abs(dp[i][j] - (dp[i - 1][j] - GAP)) < 1e-9) i--;
    else j--;
  }
  return { score: best, pairs: pairs.reverse() };
}

function compare(ref, ours) {
  const R = toEvents(ref), O = toEvents(ours);
  let best = null;
  for (let shift = -12; shift <= 12; shift++) {
    const a = align(R, O, shift);
    if (!best || a.score > best.score || (a.score === best.score && Math.abs(shift) < Math.abs(best.shift))) best = { ...a, shift };
  }
  const { pairs, shift } = best;
  const matchedNotes = [];
  for (const [i, j] of pairs) {
    const used = new Set();
    for (const r of R[i].notes) {
      const o = O[j].notes.find((b) => !used.has(b) && b.midi + shift === r.midi);
      if (o) { used.add(o); matchedNotes.push([r, o]); }
    }
  }
  let rhythmOk = 0;
  for (let k = 1; k < pairs.length; k++) {
    const dr = R[pairs[k][0]].t - R[pairs[k - 1][0]].t;
    const dO = O[pairs[k][1]].t - O[pairs[k - 1][1]].t;
    if (Math.abs(dr - dO) <= RHYTHM_TOLERANCE) rhythmOk++;
  }
  const durOk = matchedNotes.filter(([r, o]) => Math.abs(r.duration - o.duration) <= DURATION_TOLERANCE).length;
  // Precision only over the stretch of our notes that lines up with the
  // reference (a reference may cover only part of the piece).
  const span = pairs.length ? O.slice(pairs[0][1], pairs[pairs.length - 1][1] + 1) : [];
  const spanNotes = span.reduce((a, e) => a + e.notes.length, 0);
  return {
    shift,
    recall: matchedNotes.length / ref.length,
    precision: spanNotes ? matchedNotes.length / spanNotes : 0,
    rhythm: pairs.length > 1 ? rhythmOk / (pairs.length - 1) : 0,
    duration: matchedNotes.length ? durOk / matchedNotes.length : 0,
    pairs, R, O, matchedNotes,
  };
}

// ---------------------------------------------------------------------------
// Running all pairs.

const fetchBytes = async (name, dir = DIR) => {
  const r = await fetch(dir + name);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return r.arrayBuffer();
};

const pct = (v) => `${Math.round(v * 100)}%`;
const grade = (v) => (v >= 0.9 ? 'good' : v >= 0.6 ? 'fair' : 'bad');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------------------------------------------------------------------------
// A local library (not in the repository, see .gitignore): pairs of a PDF and
// a reference file, listed in LOCAL_DIR/pairs.json as
//   [{ "dir": "sub/folder/", "ref": "piece.gp", "pdfs": ["piece.pdf"], "tracks": [0] }]
// (dir relative to LOCAL_DIR; tracks optional, default: all non-drum tracks).
// References can be MIDI, Guitar Pro (.gp/.gpx/.gp3-5) or MusicXML, which
// alphaTab turns into MIDI in memory. These are for checking only, never for
// training.
//
// The same format is read from ml/data/pdmx_val/pairs.json (generated, not
// committed): PDMX scores (public domain / CC0 MuseScore engravings) that the
// digit net held out from training, with their MusicXML as the reference.

const LOCAL_SETS = [
  { dir: 'additional_guitar_lib/', group: 'local' },
  { dir: 'ml/data/pdmx_val/', group: 'pdmx' },
];

async function localPairs(groups) {
  const out = [];
  for (const { dir, group } of LOCAL_SETS) {
    if (!groups.includes(group)) continue;
    const r = await fetch(dir + 'pairs.json', { cache: 'no-store' });
    if (r.ok) out.push(...(await r.json()).map((p) => ({ ...p, dir: dir + p.dir, local: true, group })));
  }
  return out;
}

let alphaTabLoaded = null;
const loadAlphaTab = () =>
  (alphaTabLoaded ??= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/@coderline/alphatab@1.3.1/dist/alphaTab.min.js';
    s.onload = res;
    s.onerror = () => rej(new Error('could not load alphaTab'));
    document.head.appendChild(s);
  }));

async function loadReference(pair) {
  const name = pair.ref ?? pair.midi;
  const bytes = await fetchBytes(name, pair.dir);
  if (!/\.(gp|gpx|gp3|gp4|gp5|musicxml|xml)$/i.test(name)) return parseMidi(bytes);
  await loadAlphaTab();
  const settings = new alphaTab.Settings();
  const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes), settings);
  // Swing ("triplet feel") changes only how straight notes are played back,
  // not what is printed; compare against the printed rhythm.
  for (const mb of score.masterBars) mb.tripletFeel = 0;
  const midiFile = new alphaTab.midi.MidiFile();
  new alphaTab.midi.MidiFileGenerator(score, settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile, true)).generate();
  const bin = midiFile.toBinary();
  const notes = parseMidi(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  // Keep the chosen tracks only (default: every track that isn't drums).
  const tracks = score.tracks.filter((t, i) => (pair.tracks ? pair.tracks.includes(i) : !t.staves.every((s) => s.isPercussion)));
  const channels = new Set(tracks.flatMap((t) => [t.playbackInfo.primaryChannel, t.playbackInfo.secondaryChannel]));
  return notes.filter((n) => channels.has(n.ch));
}

async function run() {
  const tbody = document.querySelector('#results tbody');
  const status = document.getElementById('status');
  // ?set=repo, ?set=local, ?set=pdmx: one group only (comma-separated for several).
  const set = new URLSearchParams(location.search).get('set') || 'all';
  const groups = set === 'all' ? ['repo', 'local', 'pdmx'] : set.split(',');
  const pairs = [...(groups.includes('repo') ? PAIRS : []), ...(await localPairs(groups))];
  const totals = Object.fromEntries(['repo', 'local', 'pdmx'].map((g) => [g, { ref: 0, ours: 0, matched: 0 }]));
  for (const pair of pairs) {
    const refName = pair.ref ?? pair.midi;
    const group = totals[pair.group || 'repo'];
    let ref;
    try {
      ref = await loadReference(pair);
    } catch (e) {
      tbody.insertAdjacentHTML('beforeend', `<tr><td>${esc(refName)}</td><td class="text bad" colspan="11">${esc(e.message)}</td></tr>`);
      continue;
    }
    for (const pdf of pair.pdfs) {
      status.textContent = `Analyzing ${pdf}…`;
      const row = document.createElement('tr');
      tbody.appendChild(row);
      try {
        const t0 = performance.now();
        await loadPdf(new File([await fetchBytes(pdf, pair.dir)], pdf));
        const ours = parseMidi(writeMidi(lastScore).buffer);
        const c = compare(ref, ours);
        const bars = {};
        for (const t of lastScore.tabs) for (const b of t.barInfo) bars[b.status] = (bars[b.status] || 0) + 1;
        VAL[pdf] = { ...c, ref, ours, score: lastScore };
        group.ref += ref.length;
        group.ours += ours.length;
        group.matched += c.matchedNotes.length;
        const end = (ns) => ns.reduce((m, n) => Math.max(m, n.onset + n.duration), 0);
        row.innerHTML = `<td>${esc(pdf)}</td><td class="text">${esc(refName)}${pair.local ? ` (${pair.group})` : ''}</td><td>${ref.length}</td><td>${ours.length}</td>
          <td>${c.shift > 0 ? '+' : ''}${c.shift}</td>
          <td class="${grade(c.recall)}">${pct(c.recall)}</td><td class="${grade(c.precision)}">${pct(c.precision)}</td>
          <td class="${grade(c.rhythm)}">${pct(c.rhythm)}</td><td class="${grade(c.duration)}">${pct(c.duration)}</td>
          <td>${Math.round(end(ref))}</td><td>${Math.round(end(ours))}</td>
          <td class="text">${lastScore.beatsPerBar} beats/bar; bars ${Object.entries(bars).map(([k, v]) => `${v} ${k}`).join(', ')}; ${Math.round(performance.now() - t0)} ms</td>`;
      } catch (e) {
        console.error(e);
        row.innerHTML = `<td>${esc(pdf)}</td><td class="text">${esc(refName)}</td><td class="text bad" colspan="10">${esc(e.message)}</td>`;
      }
    }
  }
  for (const [key, label] of [['repo', 'Repository'], ['local', 'Local library'], ['pdmx', 'PDMX (held out)']]) {
    const t = totals[key];
    if (!t.ref) continue;
    tbody.insertAdjacentHTML(
      'beforeend',
      `<tr class="total"><td>${label}</td><td></td><td>${t.ref}</td><td>${t.ours}</td><td></td>
       <td colspan="7" class="text">${t.matched} reference notes found (${pct(t.matched / t.ref)}; each PDF counted against its reference)</td></tr>`,
    );
  }
  status.textContent = `Done. Fret digits read by ${digitNet ? 'the digit net' : 'template matching'}${textFretsOn ? ', from the PDF text where it has them' : ''} (?digits=templates, ?text=off to compare).`;
}

run();
