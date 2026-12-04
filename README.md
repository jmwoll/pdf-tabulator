# pdf-tabulator

> [!TIP]
> ### 🎸 Try it out here: **[jmwoll.github.io/pdf-tabulator](https://jmwoll.github.io/pdf-tabulator/)**
> Runs in your browser, nothing to install. Your PDF never leaves your machine.

Hands-free scrolling for guitar tabs in PDF files.

<p align="center">
  <img src="assets/demo.gif" width="720" alt="pdf-tabulator following a guitar tab of Minuet in G: a red caret moves through the bars, the sounding notes light up, and the page scrolls to the next line on its own">
</p>

## The problem

When playing guitar from a tab in a PDF, you have to stop and scroll by hand
every time you reach the end of what's on screen. Take a tab laid out like this:

```
| 1-Bar | 2-Bar | 3-Bar |
| 4-Bar | 5-Bar | 6-Bar |
```

- If only **one line** fits on screen, you have to scroll after bar 3.
- If **two lines** fit, you still have to scroll after bar 6.

Either way, your hands have to leave the guitar mid-song.

## What it does

pdf-tabulator is a web app: open `index.html` and drop in a PDF with guitar tab
(standard notation + tab, or tab only). It reads the tab from the PDF itself
(staffs, bars, fret numbers, rhythm, repeats) and then offers:

- **Play along**: it listens to your guitar through the microphone, works out
  where in the tab you are, and scrolls so the upcoming bars are always in view.
  A caret marks your position and the sounding notes light up.
- **Play**: plays the tab back at a tempo you choose, with the same caret and
  scrolling, to hear how a piece goes.
- **Voice control**: say "next" / "previous" to move a line, "page" /
  "previous page" to move a page (the arrow keys and PageUp/PageDown do the
  same).
- **Download MIDI** of what was read from the PDF.

Everything runs in the browser: the PDF and the microphone audio never leave
your machine. Small neural nets (fret digits, rhythm, note onsets) run locally
with onnxruntime-web.

It works best on PDFs exported from notation software (Guitar Pro, MuseScore,
TablEdit, LilyPond, …). Scanned tabs work less well. It has been tested on
several of the author's own tabs across different genres, played on different
guitars.

## Running it

It is a static page with no build step. Serve the folder with any web server,
for example:

```bash
python3 -m http.server 8765
```

and open <http://localhost:8765/>. `example_tabs/` has public-domain tabs to try
it with.

### GitHub Pages

The app is published straight from the `main` branch, with no build step: the
repository root is the site. `.nojekyll` tells GitHub Pages to serve the files as
they are instead of running them through Jekyll. To set it up once: in the
repository's **Settings → Pages**, under **Build and deployment**, choose
**Source: Deploy from a branch**, **Branch: `main`**, folder **`/ (root)`**, and
save. Every push to `main` then updates the site at
<https://jmwoll.github.io/pdf-tabulator/> within a minute or two.

## Repository

- `index.html`, `app.js`, `voice.js`: the app.
- `validate.html`: checks the PDF → MIDI conversion against reference MIDI files.
- `example_tabs/`: public-domain example tabs (PDF + MIDI + LilyPond source, CC0).
- `ml/`: training code and the trained nets the app loads (`ml/model/`); see
  `ml/README.md`.
- `docs/`: design notes and results for the ML parts.

## Credits

The nets in `ml/model/` were trained partly on
[PDMX](https://github.com/pnlong/PDMX) (CC BY 4.0) by Phillip Long, Zachary
Novack, Taylor Berg-Kirkpatrick and Julian McAuley. Credits and citations are in
`ml/README.md`. PDFs are read with [pdf.js](https://mozilla.github.io/pdf.js/).

## License

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-or-later). The example
tabs in `example_tabs/` are public domain (CC0), see `example_tabs/README.md`.
