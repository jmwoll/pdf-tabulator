\version "2.24.0"
% Ode to Joy — Ludwig van Beethoven, Symphony No. 9 (1824). Public domain.
% Open position: melody on strings 1-3, bass on the open D and A strings
% (\1 .. \6 pick the string for the tab).

\header {
  title = "Ode to Joy"
  subtitle = "from Symphony No. 9"
  composer = "Ludwig van Beethoven (1770–1827)"
}

global = { \key d \major \time 4/4 \tempo 4 = 100 }

phraseA = {
  fis'4\1 fis'\1 g'\1 a'\1 |
  a'4\1 g'\1 fis'\1 e'\1 |
  d'4\2 d'\2 e'\1 fis'\1 |
}

melody = {
  \phraseA fis'4.\1 e'8\1 e'2\1 |
  \phraseA e'4.\1 d'8\2 d'2\2 |
  e'4\1 e'\1 fis'\1 d'\2 |
  e'4\1 fis'8\1 g'\1 fis'4\1 d'\2 |
  e'4\1 fis'8\1 g'\1 fis'4\1 e'\1 |
  d'4\2 e'\1 a2\3 |
  \phraseA e'4.\1 d'8\2 d'2\2 \bar "|."
}

bass = {
  d2\4 d\4 | a,\5 a,\5 | d\4 d\4 | a,\5 a,\5 |
  d2\4 d\4 | a,\5 a,\5 | d\4 d\4 | a,\5 d\4 |
  a,2\5 d\4 | a,\5 d\4 | a,\5 a,\5 | d\4 a,\5 |
  d2\4 d\4 | a,\5 a,\5 | d\4 d\4 | a,\5 d\4 |
}

\include "guitar-duo.ily"
