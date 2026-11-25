\version "2.24.0"
% Mary Had a Little Lamb — traditional American melody (1830s). Public domain.
\header { title = "Mary Had a Little Lamb" composer = "Traditional (USA, 1830s)" }
global = { \key c \major \time 4/4 \tempo 4 = 120 }
melody = {
  e'4 d' c' d' | e' e' e'2 | d'4 d' d'2 | e'4 g' g'2 |
  e'4 d' c' d' | e' e' e' e' | d' d' e' d' | c'1 \bar "|."
}
\include "guitar-solo.ily"
