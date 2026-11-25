\version "2.24.0"
% Eine kleine Nachtmusik (opening) — Wolfgang Amadeus Mozart, K. 525 (1787). Public domain.
\header { title = "Eine kleine Nachtmusik" subtitle = "opening" composer = "Wolfgang Amadeus Mozart (1756–1791)" }
global = { \key g \major \time 4/4 \tempo 4 = 120 }
melody = {
  g4 r8 d g4 r8 d | g8 d g b d'4 r |
  c'4 r8 a c'4 r8 a | c'8 a fis a d4 r \bar "|."
}
\include "guitar-solo.ily"
