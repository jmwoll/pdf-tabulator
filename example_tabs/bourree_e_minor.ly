\version "2.24.0"
% Bourrée in E minor — Johann Sebastian Bach, from the Lute Suite in E minor,
% BWV 996 (c. 1710). Public domain.
%
% Two-part counterpoint at the original lute pitch, which lies in first
% position on the guitar: the upper voice on strings 1-4, the bass on strings
% 4-6. Both halves are played twice; the repeats are written out. Where the
% lute bass goes below the guitar's low E it is taken up an octave (D3 for
% D2), and \5 moves a bass note off the 4th string when the upper voice is
% sounding there.

\header {
  title = "Bourrée"
  subtitle = "from Lute Suite in E minor, BWV 996"
  composer = "Johann Sebastian Bach (1685–1750)"
}

global = { \key e \minor \time 2/2 \tempo 2 = 60 \partial 4 }

trebleA = {
  g'4 fis'8 e' dis'4 e'8 fis' | b4 cis'8 dis' e'4 d'8 c' |
  b4 a8 g fis4 g8 a | b8 a g fis e4 e'8 fis' |
  g'4 fis'8 e' dis'4 e'8 fis' | b4 cis'8 dis' e'4 d'8 c' |
  b4 a8 g fis4. g8 | <b, d g>2.
}

trebleB = {
  d'4 a8 c' b4 g'8 d' | e'4 b8 d' c'4 b8 a |
  gis4 a8 b c'4 b8 a | a2. d'8 a |
  b4 g'8 d' e'4 b8 d' | c'4 a'8 e' fis'4 cis'8 e' |
  d'4 cis'8 b ais4. b8 | b2. b'8 fis' |
  gis'4 fis'8 e' a'4 e'8 g' | fis'4 e'8 d' g'4 d'8 f' |
  e'4 a'8 e' fis'4 cis'8 e' | dis'4 b2 e'8 b |
  c'4 d'8 a b4 c'8 g | a4 b8 fis g4 fis8 e |
  dis4 e8 fis g4 fis8 e | e2.
}

melody = {
  e'8 fis' |
  \trebleA e'8 fis' |
  \trebleA b8 g |
  \trebleB b8 g |
  \trebleB \bar "|."
}

bassA = {
  e,4 a, b, a, | g,4 fis, e, fis, |
  g,4 a, b, a, | g,4 b, e,8 fis, g, fis, |
  e,4 a, b, a, | g,4 fis, e, fis, |
  g,4 c d\5 d\5 | g,2.
}

bassB = {
  fis,4 d g, b, | c4 gis, a, d |
  e4 a, e e, | a,8 b, a, g, fis,4 d |
  g,4 b, c gis, | a,4 cis d ais, |
  b,4 e fis fis, | b,8 ais, b, cis dis4 b, |
  e4 d cis a, | d4 c b, g, |
  c4 b, a, fis, | b,4. c8 b, a, gis,4 |
  a,8 e fis4 g,8 dis e4 | fis,8 cis dis4\5 e, a, |
  b,4 a, b,2 | e,2.
}

bass = {
  g,8 fis, |
  \bassA g,8 fis, |
  \bassA g,4 |
  \bassB g,4 |
  \bassB
}

\include "guitar-duo.ily"
