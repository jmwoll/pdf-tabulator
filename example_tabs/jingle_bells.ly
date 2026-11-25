\version "2.24.0"
% Jingle Bells (chorus) — James Lord Pierpont, 1857. Public domain.
\header { title = "Jingle Bells" subtitle = "chorus" composer = "James Lord Pierpont (1822–1893)" }
global = { \key g \major \time 4/4 \tempo 4 = 120 }
melody = {
  b4 b b2 | b4 b b2 | b4 d' g4. a8 | b1 |
  c'4 c' c'4. c'8 | c'4 b b b8 b | b4 a a b | a2 d' |
  b4 b b2 | b4 b b2 | b4 d' g4. a8 | b1 |
  c'4 c' c' c' | c'4 b b b8 b | d'4 d' c' a | g1 \bar "|."
}
\include "guitar-solo.ily"
