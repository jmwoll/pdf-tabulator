\version "2.24.0"
% We Wish You a Merry Christmas — traditional English carol. Public domain.
\header { title = "We Wish You a Merry Christmas" composer = "Traditional (England)" }
global = { \key g \major \time 3/4 \tempo 4 = 140 \partial 4 }
melody = {
  d4 |
  g4 g8 a g fis | e4 e e | a4 a8 b a g | fis4 d d |
  b4 b8 c' b a | g4 e d8 d | e4 a fis | g2 \bar "|."
}
\include "guitar-solo.ily"
