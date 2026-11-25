\version "2.24.0"
% Für Elise (opening) — Ludwig van Beethoven, 1810. Public domain.

\header {
  title = "Für Elise"
  subtitle = "opening theme"
  composer = "Ludwig van Beethoven (1770–1827)"
}

global = { \key a \minor \time 3/8 \tempo 8 = 150 \partial 8 }

melody = {
  e'16 dis' |
  e'16 dis' e' b d' c' | a8 r16 c e a | b8 r16 e gis b | c'8 r16 e e' dis' |
  e'16 dis' e' b d' c' | a8 r16 c e a | b8 r16 e c' b | a4. \bar "|."
}

bass = {
  r8 |
  r4. | a,8 r4 | e,8 r4 | a,8 r4 |
  r4. | a,8 r4 | e,8 r4 | a,4. |
}

\include "guitar-duo.ily"
