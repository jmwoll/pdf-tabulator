\version "2.24.0"
% Romanza ("Spanish Romance") — anonymous, Spain, 19th century. Public domain.
%
% Continuous triplet arpeggios: each beat starts with a melody note (mostly on
% the 1st string) followed by two notes of the chord on the strings below, over
% a bass held for the whole bar. First part in E minor, second part in E major
% with barre shapes up the neck. \1 .. \6 pick the string.

\header {
  title = "Romanza"
  subtitle = "Spanish Romance"
  composer = "Anonymous (Spain, 19th century)"
}

global = { \key e \minor \time 3/4 \tempo "Andante" 4 = 69 }

% One beat: melody note, then two chord notes.
partOne = \tuplet 3/2 4 {
  b'8\1 b\2 g\3   b'\1 b\2 g\3   b'\1 b\2 g\3 |
  b'8\1 b\2 g\3   a'\1 b\2 g\3   g'\1 b\2 g\3 |
  g'8\1 b\2 g\3   fis'\1 b\2 g\3 e'\1 b\2 g\3 |
  e'8\1 b\2 g\3   g'\1 b\2 g\3   b'\1 b\2 g\3 |
  e''8\1 b\2 g\3  e''\1 b\2 g\3  e''\1 b\2 g\3 |
  e''8\1 b\2 g\3  d''\1 b\2 g\3  c''\1 b\2 g\3 |
  c''8\1 e'\2 c'\3 b'\1 e'\2 c'\3 a'\1 e'\2 c'\3 |
  a'8\1 e'\2 c'\3  b'\1 e'\2 c'\3 c''\1 e'\2 c'\3 |
  b'8\1 fis'\2 dis'\3 c''\1 fis'\2 dis'\3 b'\1 fis'\2 dis'\3 |
  dis''8\1 fis'\2 dis'\3 c''\1 fis'\2 dis'\3 b'\1 fis'\2 dis'\3 |
  b'8\1 b\2 g\3   a'\1 b\2 g\3   g'\1 b\2 g\3 |
  g'8\1 b\2 g\3   fis'\1 b\2 g\3 e'\1 b\2 g\3 |
  fis'8\1 b\2 a\3 fis'\1 b\2 a\3 fis'\1 b\2 a\3 |
  fis'8\1 b\2 a\3 g'\1 b\2 a\3   fis'\1 b\2 a\3 |
  e'8\1 b\2 g\3   e'\1 b\2 g\3   e'\1 b\2 g\3 |
}

partTwo = \tuplet 3/2 4 {
  gis'8\1 b\2 gis\3 gis'\1 b\2 gis\3 gis'\1 b\2 gis\3 |
  gis'8\1 b\2 gis\3 fis'\1 b\2 gis\3 e'\1 b\2 gis\3 |
  e'8\1 a\3 fis\4   dis'\2 a\3 fis\4 dis'\2 a\3 fis\4 |
  dis'8\2 a\3 fis\4 cisis'\2 a\3 fis\4 dis'\2 a\3 fis\4 |
  cis''8\1 fis'\2 dis'\3 cis''\1 fis'\2 dis'\3 cis''\1 fis'\2 dis'\3 |
  cis''8\1 fis'\2 dis'\3 dis''\1 fis'\2 dis'\3 cis''\1 fis'\2 dis'\3 |
  cis''8\1 gis'\2 e'\3 b'\1 gis'\2 e'\3 b'\1 gis'\2 e'\3 |
  b'8\1 gis'\2 e'\3 cis''\1 gis'\2 e'\3 dis''\1 gis'\2 e'\3 |
  e''8\1 gis'\2 e'\3 e''\1 gis'\2 e'\3 e''\1 gis'\2 e'\3 |
  e''8\1 gis'\2 e'\3 dis''\1 gis'\2 e'\3 d''\1 gis'\2 e'\3 |
  cis''8\1 e'\2 cis'\3 cis''\1 e'\2 cis'\3 cis''\1 e'\2 cis'\3 |
  cis''8\1 e'\2 cis'\3 b'\1 e'\2 cis'\3 a'\1 e'\2 cis'\3 |
  gis'8\1 dis'\2 b\3 gis'\1 dis'\2 b\3 gis'\1 dis'\2 b\3 |
  gis'8\1 dis'\2 b\3 a'\1 dis'\2 b\3 fis'\1 dis'\2 b\3 |
  e'8\1 b\2 gis\3 e'\1 b\2 gis\3 e'\1 b\2 gis\3 |
}

melody = {
  \partOne e'2\1 r4 |
  % No cautionary key signature at a line end: it would leave a stub of tab
  % staff after the last bar of the line.
  \set Staff.explicitKeySignatureVisibility = #end-of-line-invisible
  \key e \major
  \partTwo e'2\1 r4 \bar "|."
}

bass = {
  e,2.\6 | e,\6 | e,\6 | e,\6 | e,\6 | e,\6 | a,\5 | a,\5 |
  b,\6 | b,\6 | e,\6 | e,\6 | b,\5 | dis\4 | e4\4 b,\5 g,\6 | e,2\6 s4 |
  e,2.\6 | e,\6 | a,\5 | a,\5 | b,\6 | b,\6 | e,\6 | e,\6 |
  e,\6 | e,\6 | a,\5 | a,\5 | b,\5 | b,\5 | e4\4 b,\5 gis,\6 | e,2\6 s4 |
}

\include "guitar-duo.ily"
