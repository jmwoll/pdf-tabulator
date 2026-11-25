# pdf-tabulator

Hands-free scrolling for guitar tabs in PDF files.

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

## The goal

pdf-tabulator should let a guitar player:

1. **Load a PDF** containing a guitar tab.
2. **Start playing** from any position within the tab.
3. **Let the software follow along:** pdf-tabulator works out where in the tab
   the player currently is and **scrolls automatically** at the right moment,
   so the upcoming bars are always visible.

## Status

Early planning. Nothing is implemented yet.
