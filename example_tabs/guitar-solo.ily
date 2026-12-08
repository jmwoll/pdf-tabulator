% Shared layout for a single-voice example: notation (treble_8) above tab,
% plus a MIDI file of the same notes. The including file defines
% \header, global (key, time, tempo, pickup) and melody.
% Pitches are entered as they sound; treble_8 writes them an octave higher.

\paper {
  #(set-paper-size "a4")
  system-system-spacing.basic-distance = #18
}
\header {
  arranger = "arr. for guitar"
  tagline = ##f
}

\score {
  <<
    \new Staff \with { \omit StringNumber } << \clef "treble_8" \global \melody >>
    \new TabStaff { \melody }
  >>
  \layout { indent = 0 }
}

% Repeats are played out in the MIDI, as the app plays them.
\score {
  \unfoldRepeats
  \new Staff \with { midiInstrument = "acoustic guitar (steel)" } << \global \melody >>
  \midi { }
}
