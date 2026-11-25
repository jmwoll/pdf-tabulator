\version "2.24.0"
% Frère Jacques — traditional French round, 18th century. Public domain.
\header { title = "Frère Jacques" composer = "Traditional (France)" }
global = { \key g \major \time 4/4 \tempo 4 = 100 }
melody = {
  g4 a b g | g a b g | b c' d'2 | b4 c' d'2 |
  d'8 e' d' c' b4 g | d'8 e' d' c' b4 g | g d g2 | g4 d g2 \bar "|."
}
\include "guitar-solo.ily"
