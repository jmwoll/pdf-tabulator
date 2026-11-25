# Example tabs

Example guitar tabs for trying out and testing pdf-tabulator. Each piece comes as a
PDF (notation + tab) together with a MIDI file of exactly the same notes, so the
PDF-to-MIDI conversion can be checked against it (see `validate.html`).

## Public domain

**Everything in this folder is in the public domain.**

- The music itself is old enough that no copyright or author's rights apply anymore.
- The arrangements, MIDI files, LilyPond sources, PDFs and scripts here were made
  for this project from scratch (not copied from existing editions or recordings)
  and are dedicated to the public domain under
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).

You may copy, change and use them for any purpose, without asking and without
giving credit.

## Pieces

### Ode to Joy

Ludwig van Beethoven (1770–1827), theme from the last movement of Symphony No. 9
(1824). Arranged for guitar: 16 bars, D major, 4/4, ♩ = 100, melody plus a bass
line on the open D and A strings, open position.

| File | What it is |
|---|---|
| `ode_to_joy.pdf` | The tab: standard notation and tab, one A4 page |
| `ode_to_joy.mid` | The same notes as MIDI (the reference for the PDF) |
| `ode_to_joy.ly` | LilyPond source of the PDF, with the string chosen for each note |
| `ode_to_joy.py` | Script that writes the MIDI file |

To rebuild them (from inside this folder):

```bash
lilypond ode_to_joy.ly
```

```bash
python3 ode_to_joy.py ode_to_joy.mid
```
