% Shared layout for a two-voice example: melody (stems up) and bass (stems
% down) in notation (treble_8) above tab, plus a MIDI file of the same notes.
% The including file defines \header, global (key, time, tempo, pickup),
% melody and bass. Pitches are entered as they sound; treble_8 writes them an
% octave higher.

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
    \new Staff \with { \omit StringNumber } <<
      \clef "treble_8"
      \global
      \new Voice { \voiceOne \melody }
      \new Voice { \voiceTwo \bass }
    >>
    \new TabStaff <<
      \new TabVoice { \melody }
      \new TabVoice { \bass }
    >>
  >>
  \layout { indent = 0 }
}

% Repeats are played out in the MIDI, as the app plays them.
\score {
  \unfoldRepeats
  \new Staff \with { midiInstrument = "acoustic guitar (steel)" } <<
    \global
    \new Voice { \melody }
    \new Voice { \bass }
  >>
  \midi { }
}
