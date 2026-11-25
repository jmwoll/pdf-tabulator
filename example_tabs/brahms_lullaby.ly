\version "2.24.0"
% Lullaby (Wiegenlied, Op. 49 No. 4) — Johannes Brahms, 1868. Public domain.
\header { title = "Brahms' Lullaby" composer = "Johannes Brahms (1833–1897)" }
global = { \key c \major \time 3/4 \tempo 4 = 72 \partial 4 }
melody = {
  e8 e |
  g4. e8 e4 | g2 e8 g | c'4 b4. a8 | a4 g d8 e |
  f4 d d8 e | f2 d8 f | b8 a g4 b | c'2 c8 c |
  c'2 a8 f | g2 e8 c | f4 g a | e2 c8 c |
  c'2 a8 f | g2 e8 c | f4 e d | c2 \bar "|."
}
\include "guitar-solo.ily"
