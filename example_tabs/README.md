# Example tabs

Example guitar tabs for trying out and testing pdf-tabulator. Each piece comes as a
PDF (standard notation + tab) together with a MIDI file of exactly the same notes,
both built from one LilyPond source, so the PDF-to-MIDI conversion can be checked
against it (see `validate.html`).

## Public domain

**Everything in this folder is in the public domain.**

- The music itself is old enough that no copyright or author's rights apply
  anymore: traditional tunes, and works by composers who died long ago (see the
  list below).
- The arrangements, LilyPond sources, PDFs, MIDI files and scripts here were made
  for this project from scratch (not copied from existing editions or recordings)
  and are dedicated to the public domain under
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

You may copy, change and use them for any purpose, without asking and without
giving credit.

## Pieces

Simple guitar arrangements, mostly in open position, written down from the
well-known melodies. "Melody + bass" pieces have two voices (melody stems up,
bass stems down), "chord melody" harmonizes every melody note with a full
chord; the others are melody only.

| Piece | Composer / origin | Key, time | Voices | Also tests |
|---|---|---|---|---|
| `amazing_grace` | Hymn tune "New Britain" (1829) | G major, 3/4 | melody + bass | pickup bar |
| `brahms_lullaby` | Johannes Brahms (1833–1897), 1868 | C major, 3/4 | melody | pickup bar |
| `deck_the_halls` | Traditional (Wales) | F major, 4/4 | melody | flats, dotted rhythms |
| `eine_kleine_nachtmusik` | W. A. Mozart (1756–1791), 1787 — opening | G major, 4/4 | melody | rests |
| `frere_jacques` | Traditional (France) | G major, 4/4 | melody | |
| `fur_elise` | Ludwig van Beethoven (1770–1827), 1810 — opening | A minor, 3/8 | melody + bass | 16th notes, rests, pickup |
| `greensleeves` | Traditional (England, 16th century) | A minor, 3/4 | melody + bass | pickup bar, accidentals |
| `happy_birthday` | Mildred J. Hill (1859–1916), 1893 — melody only, no lyrics | G major, 3/4 | melody | pickup bar, dotted 8th + 16th |
| `jingle_bells` | James Lord Pierpont (1822–1893), 1857 — chorus | G major, 4/4 | melody | |
| `joy_to_the_world` | Lowell Mason (1792–1872), after Handel, 1839 | D major, 2/4 | melody | 2/4, 16th notes |
| `london_bridge` | Traditional (England) | C major, 4/4 | melody | |
| `mary_had_a_little_lamb` | Traditional (USA, 1830s) | C major, 4/4 | melody | |
| `minuet_in_g` | Christian Petzold (1677–1733), 1725 | G major, 3/4 | melody + bass | |
| `mountain_king` | Edvard Grieg (1843–1907), 1875 — opening | B minor, 4/4 | melody | many accidentals |
| `ode_to_joy` | Ludwig van Beethoven (1770–1827), 1824 | D major, 4/4 | melody + bass | |
| `ode_to_joy_ver2` | Ludwig van Beethoven (1770–1827), 1824 — **ver 2** | D major, 4/4 | melody + bass | bass on beats 1 and 3 with rests, walk-ups |
| `row_your_boat` | Traditional (1852) | C major, 6/8 | melody | 6/8 |
| `silent_night` | Franz Xaver Gruber (1787–1863), 1818 | C major, 6/8 | melody | 6/8 |
| `twinkle_twinkle` | Traditional (France, 1761) | C major, 4/4 | melody | |
| `twinkle_twinkle_jazz` | Traditional (France, 1761) — **jazz version** | C major, 4/4 | chord melody | 4–6-note chords, chord symbols, accidentals |
| `we_wish_you` | Traditional (England) | G major, 3/4 | melody | pickup bar |
| `when_the_saints` | Traditional spiritual | C major, 4/4 | melody | 3-beat pickup, ties |
| `yankee_doodle` | Traditional (18th century) | G major, 2/4 | melody | 2/4, dotted 8th + 16th |

The jazz version of Twinkle, Twinkle is a chord-melody arrangement: every
melody note is the top note of its own chord (C6, Cmaj7, Dm7, G13, …), with
chromatic diminished passing chords, a backdoor B♭7, a ii–V–i into A minor
with E7♯9, altered dominants and A♭13 sliding down to G13. The chord shapes
are noted in its source file.

For each piece there are three files: `name.ly` (the LilyPond source, with the
notes as they sound), `name.pdf` (the tab) and `name.mid` (the same notes as MIDI).
`guitar-solo.ily` and `guitar-duo.ily` hold the shared page layout.

## Rebuilding

Needs [LilyPond](https://lilypond.org) (macOS: `brew install lilypond`). From
inside this folder, rebuild all pieces:

```bash
./build.sh
```

or just one:

```bash
./build.sh greensleeves.ly
```
