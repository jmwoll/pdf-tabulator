% Ode to Joy (Beethoven, 1824; public domain), own guitar arrangement.
% Notes and rhythm match ode_to_joy.mid exactly (pdf-tabulator test pair).
% Render: lilypond ode_to_joy.ly  ->  ode_to_joy.pdf
%
% Pitches are entered as they sound; the treble_8 clef writes them an octave
% higher, as usual for guitar. \1 .. \6 pick the string for the tab.
% Open position: melody on strings 1-3, bass on the open D and A strings.

\version "2.24.0"

\header {
  title = "Ode to Joy"
  subtitle = "from Symphony No. 9"
  composer = "Ludwig van Beethoven (1770–1827)"
  arranger = "arr. for guitar"
  tagline = ##f
}

\paper {
  #(set-paper-size "a4")
  system-system-spacing.basic-distance = #18
}

phraseA = {
  fis'4\1 fis'\1 g'\1 a'\1 |
  a'4\1 g'\1 fis'\1 e'\1 |
  d'4\2 d'\2 e'\1 fis'\1 |
}

melody = {
  \phraseA fis'4.\1 e'8\1 e'2\1 | \break
  \phraseA e'4.\1 d'8\2 d'2\2 | \break
  e'4\1 e'\1 fis'\1 d'\2 |
  e'4\1 fis'8\1 g'\1 fis'4\1 d'\2 |
  e'4\1 fis'8\1 g'\1 fis'4\1 e'\1 |
  d'4\2 e'\1 a2\3 | \break
  \phraseA e'4.\1 d'8\2 d'2\2 \bar "|."
}

bass = {
  d2\4 d\4 | a,\5 a,\5 | d\4 d\4 | a,\5 a,\5 |
  d2\4 d\4 | a,\5 a,\5 | d\4 d\4 | a,\5 d\4 |
  a,2\5 d\4 | a,\5 d\4 | a,\5 a,\5 | d\4 a,\5 |
  d2\4 d\4 | a,\5 a,\5 | d\4 d\4 | a,\5 d\4 |
}

global = {
  \key d \major
  \time 4/4
  \tempo 4 = 100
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
