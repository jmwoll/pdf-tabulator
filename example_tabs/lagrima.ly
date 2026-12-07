\version "2.24.0"
% Lágrima (prelude) — Francisco Tárrega (1852–1909). Public domain.
%
% Solo guitar: melody (stems up) over a lower voice that carries the bass and
% the inner notes of the harmony. E major, then the middle part in E minor,
% then the opening again (the da capo is written out). \1 .. \6 pick the
% string; the opening melody climbs the 1st string (frets 4-5-7) over the bass
% walking up the 4th string, and bar 5 is played around the 9th fret.

\header {
  title = "Lágrima"
  composer = "Francisco Tárrega (1852–1909)"
}

global = { \key e \major \time 3/4 \tempo "Andante" 4 = 66 }

melodyA = {
  gis'4\1 a'\1 b'\1 | fis'2.\1 |
  gis'4\1 a'\1 b'\1 | fis'2.\1 |
  e''4\1 dis''\1 cis''\1 |
  b'8\1 gis'\1 cis'\2 e'\1 fis'\1 a'\1 |
  gis'8\1 e'\1 cis'\2 fis'4\1 <a\3 dis'\2>8 |
  <gis\3 e'\1>2 r4 |
}

melodyB = {
  \key e \minor
  g'8\1 c''\1 b'\1 e'\1 fis'\1 g'\1 | e'2.\1 |
  r8 e''\1 r c''\1 r a'\1 | <dis'\2 fis'\1>2 r8 fis'\1 |
  g'4\1 a'\1 b'\1 | d''8\1 c''\1 b'\1 a'\2 g'\2 fis'\2 |
  e'8\1 b\2 fis'\1 c'\2 b\2 a\3 | <g\3 e'\1>2 r4 |
  \key e \major
}

bassA = {
  e8\4 b\2 fis\4 b\2 gis\4 b\2 | dis8\4 b\2 a\3 b\2 b,\5 b\2 |
  e8\4 b\2 fis\4 b\2 gis\4 b\2 | dis8\4 b\2 a\3 b\2 b,\5 b\2 |
  cis'8\4 e'\3 b\4 e'\3 a\5 fis'\3 |
  e,4\6 a,2\5 |
  b,4\5 ais,\5 b,\5 |
  e4\4 e,\6 s4 |
}

bassB = {
  <e,\6 b\2>2 <b,\5 a\3 dis'\2>4 |
  e,8\6 <a\3 c'\2> <g\3 b\2> <fis\4 a\3> <e\4 g\3> <fis\4 a\3> |
  <e,\6 g\3 b\2>4 a\4 fis\4 |
  b,8\5 b\3 c'\3 b\3 b4\3 |
  e8\4 b\2 fis\4 b\2 g\4 b\2 |
  a,2.\5 |
  g,4\6 a,\5 b,8\5 dis\4 |
  e4\4 e,\6 s4 |
}

melody = { \melodyA \melodyB \melodyA \bar "|." }
bass = { \bassA \bassB \bassA }

\include "guitar-duo.ily"
