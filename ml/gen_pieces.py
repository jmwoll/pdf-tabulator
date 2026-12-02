#!/usr/bin/env python3
"""Random guitar pieces as LilyPond sources, for training data.

Every piece is random but playable-looking music (melody, melody + bass, or
chords) with a random engraving style (staff size, tab font, weight, digit
size, line thickness, white-out behind digits, tab-only rows with rhythm
stems, grace notes, slides). Next to each `name.ly` goes a `name.json` that
says, for every note, where it sits in the source (line:char, the key of
LilyPond's point-and-click links in the PDF) and which string and fret it is
on. The links' rectangles in the PDF are then the exact boxes of the drawn
fret numbers.

Usage: python3 ml/gen_pieces.py OUT_DIR [COUNT] [SEED]
"""

import json
import os
import random
import sys

OPEN = [64, 59, 55, 50, 45, 40]  # string 1..6
NAMES = ['c', 'cis', 'd', 'dis', 'e', 'f', 'fis', 'g', 'gis', 'a', 'ais', 'b']
FONTS = [
    'TeX Gyre Schola', 'C059', 'Times New Roman', 'Times', 'Georgia', 'Palatino', 'Baskerville',
    'Arial', 'Helvetica', 'TeX Gyre Heros', 'Verdana', 'Tahoma', 'Trebuchet MS',
    'Avenir', 'Futura', 'Gill Sans', 'Optima', 'Lucida Grande', 'Arial Narrow',
    'Courier New', 'Courier', 'Menlo', 'American Typewriter', 'Rockwell', 'Comic Sans MS',
]
METERS = [('4/4', 16), ('3/4', 12), ('2/4', 8), ('6/8', 12)]
# Durations in sixteenths -> LilyPond duration.
DUR = {1: '16', 2: '8', 3: '8.', 4: '4', 6: '4.', 8: '2', 12: '2.', 16: '1'}


def pitch(midi):
    octave = midi // 12 - 1
    marks = octave - 3
    return NAMES[midi % 12] + ("'" * marks if marks > 0 else ',' * -marks)


def fret_choice(rng):
    r = rng.random()
    if r < 0.55:
        return rng.randint(0, 5)
    if r < 0.88:
        return rng.randint(5, 12)
    return rng.randint(12, 22)


def split_bar(rng, length, busy):
    """Durations (sixteenths) filling a bar; `busy` favours short notes."""
    out, left = [], length
    while left:
        opts = [d for d in DUR if d <= left]
        weights = [(1 / d) ** busy for d in opts]
        d = rng.choices(opts, weights)[0]
        out.append(d)
        left -= d
    return out


class Writer:
    """Collects source lines and remembers where every note token starts."""

    def __init__(self):
        self.lines = []
        self.notes = {}

    def line(self, text=''):
        self.lines.append(text)

    def music_line(self, parts):
        """parts: list of (text, note_or_None); notes are (string, fret)."""
        lineno = len(self.lines) + 1
        text = '  '
        for t, note in parts:
            if note is not None:
                self.notes[f'{lineno}:{len(text)}'] = note
            text += t
        self.lines.append(text)


def note_token(string, fret, dur=''):
    return f'{pitch(OPEN[string - 1] + fret)}{dur}\\{string}'


def event_parts(rng, strings, dur, style, when=(0, 0)):
    """One event (single note, chord or rest) as token parts. Notes are
    recorded as (string, fret, bar, onset in sixteenths); grace notes get
    onset -1 (no time of their own)."""
    bar, pos = when
    if rng.random() < style['rests']:
        return [(f'r{DUR[dur]} ', None)]
    parts = []
    if rng.random() < style['grace']:
        s, f = rng.choice(strings), fret_choice(rng)
        parts.append(('\\grace ', None))
        parts.append((note_token(s, f, '8'), (s, f, bar, -1)))
        parts.append((' ', None))
    if style['chords'] and rng.random() < 0.6:
        k = rng.randint(2, min(5, len(strings)))
        chosen = sorted(rng.sample(strings, k))
        base = rng.randint(0, 9)
        parts.append(('<', None))
        for i, s in enumerate(chosen):
            f = max(0, base + rng.randint(-1, 3)) if rng.random() < 0.85 else 0
            parts.append((note_token(s, f), (s, f, bar, pos)))
            if i < len(chosen) - 1:
                parts.append((' ', None))
        parts.append((f'>{DUR[dur]}', None))
    elif rng.random() < style['dead']:
        # Dead note: an "X" in the tab, recorded with fret -1 ("not a digit").
        s, f = rng.choice(strings), fret_choice(rng)
        parts.append(('\\deadNote ', None))
        parts.append((note_token(s, f, DUR[dur]), (s, -1, bar, pos)))
    else:
        s, f = rng.choice(strings), fret_choice(rng)
        parts.append((note_token(s, f, DUR[dur]), (s, f, bar, pos)))
    if rng.random() < style['gliss']:
        parts.append(('\\glissando', None))
    parts.append((' ', None))
    return parts


def voice(w, name, rng, meter_len, bars, strings, style):
    w.line(f'{name} = {{')
    for bar in range(bars):
        parts = []
        pos = 0
        for d in split_bar(rng, meter_len, style['busy']):
            parts += event_parts(rng, strings, d, style, (bar, pos))
            pos += d
        parts.append(('|', None))
        w.music_line(parts)
    w.line('}')
    w.line()


def piece(rng, title):
    meter, meter_len = rng.choice(METERS)
    kind = rng.choice(['melody', 'duo', 'chords'])
    tab_only = rng.random() < 0.3
    style = {
        'busy': rng.uniform(0.3, 1.3),
        'rests': rng.uniform(0, 0.12),
        'grace': rng.choice([0, 0, 0.05, 0.12]),
        'gliss': rng.choice([0, 0, 0.04, 0.1]),
        'chords': kind == 'chords',
        'dead': rng.choice([0, 0, 0.04]),
    }
    bars = rng.randint(10, 28)
    w = Writer()
    w.line('\\version "2.24.0"')
    w.line(f'#(set-global-staff-size {rng.choice([14, 16, 17, 18, 20, 22, 24])})')
    w.line(f'\\header {{ title = "{title}" tagline = ##f }}')
    w.line('\\paper { #(set-paper-size "%s") indent = 0 }' % rng.choice(['a4', 'letter']))
    w.line(f'global = {{ \\time {meter} }}')
    if kind == 'duo':
        voice(w, 'melody', rng, meter_len, bars, [1, 2, 3], style)
        style_b = dict(style, busy=0.2, grace=0, gliss=0, dead=0, rests=0.05)
        voice(w, 'bass', rng, meter_len, bars, [4, 5, 6], style_b)
    else:
        voice(w, 'melody', rng, meter_len, bars, [1, 2, 3, 4, 5, 6], style)

    font = rng.choice(FONTS)
    tab_with = [
        f'\\override TabNoteHead.font-name = "{font}{rng.choices(["", " Bold", " Italic", " Bold Italic"], [0.5, 0.25, 0.12, 0.13])[0]}"',
        f'\\override TabNoteHead.font-size = #{rng.choice([-3, -2.5, -2, -1.5, -1, -1])}',
        f'\\override StaffSymbol.thickness = #{rng.choice([0.6, 0.8, 1, 1, 1.3, 1.8])}',
    ]
    if rng.random() < 0.4:
        tab_with.append('\\override TabNoteHead.whiteout = ##f')
    voices = '\\new TabVoice { \\melody }' + (' \\new TabVoice { \\bass }' if kind == 'duo' else '')
    full = '\\tabFullNotation ' if tab_only and rng.random() < 0.6 else ''
    w.line('\\score {')
    w.line('  <<')
    if not tab_only:
        staff_voices = '\\new Voice { \\voiceOne \\melody } \\new Voice { \\voiceTwo \\bass }' if kind == 'duo' else '\\melody'
        w.line(f'    \\new Staff \\with {{ \\omit StringNumber }} << \\clef "treble_8" \\global {staff_voices} >>')
    w.line(f'    \\new TabStaff \\with {{ {" ".join(tab_with)} }} << {full}\\global {voices} >>')
    w.line('  >>')
    w.line('  \\layout { \\context { \\Score \\override Glissando.breakable = ##t } }')
    w.line('}')
    return '\n'.join(w.lines) + '\n', w.notes, {'font': font, 'kind': kind, 'tab_only': tab_only, 'meter_len': meter_len}


def main():
    out = sys.argv[1]
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 100
    seed = int(sys.argv[3]) if len(sys.argv) > 3 else 1
    os.makedirs(out, exist_ok=True)
    for i in range(count):
        rng = random.Random(seed * 100000 + i)
        name = f'p{seed:02d}_{i:04d}'
        src, notes, meta = piece(rng, name)
        with open(os.path.join(out, name + '.ly'), 'w') as f:
            f.write(src)
        with open(os.path.join(out, name + '.json'), 'w') as f:
            json.dump({'notes': {k: list(v) for k, v in notes.items()}, **meta}, f)


if __name__ == '__main__':
    main()
