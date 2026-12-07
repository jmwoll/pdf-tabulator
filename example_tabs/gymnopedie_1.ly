\version "2.24.0"
% Gymnopédie No. 1 (first strophe) — Erik Satie (1866–1925), 1888. Public
% domain.
%
% The piano's three layers on one guitar: a bass on beat 1, a chord on beat 2
% held to the end of the bar, and the melody (stems up) an octave below the
% piano, so it lies on strings 1-3. Where the melody sinks into the chord's
% register the chord is thinned to the notes below it. \1 .. \6 pick the
% string.

\header {
  title = "Gymnopédie No. 1"
  subtitle = "Lent et douloureux"
  composer = "Erik Satie (1866–1925)"
}

global = { \key d \major \time 3/4 \tempo 4 = 72 }

gChord = { g,4\6 <b\3 d'\2 fis'\1>2 }
dChord = { d4\4 <a\3 cis'\2 fis'\1>2 }

phraseMelody = {
  s4 fis'\1 a'\1 | g'4\1 fis'\1 cis'\2 | b4\2 cis'\2 d'\2 | a2.\3 |
}
phraseBass = {
  g,4\6 <b\3 d'\2>2 | d4\4 a2\3 | g,4\6 <d\5 fis\4>2 | d4\5 fis2\4 |
}

melody = {
  s2. | s2. | s2. | s2. |
  \phraseMelody
  s2. | s2. | s2. | s2. |
  \phraseMelody
  cis'2.\2 | fis'2.\1 | e2.\4 ~ | e2.\4 | s2. |
  a4\3 b\2 c'\2 | e'4\1 d'\2 b\2 | d'4\2 c'\2 b\2 | d'2.\2 ~ | d'2\2 d'4\2 |
  e'4\1 f'\1 g'\1 | a'4\1 c'\2 d'\2 | e'4\1 d'\2 b\2 | d'2.\2 ~ | d'2\2 d'4\2 |
  g'2.\1 | fis'2.\1 | b4\2 a\3 b\2 | cis'4\2 d'\2 e'\1 | cis'4\2 d'\2 e'\1 |
  fis2.\4 | <e\4 g\3 c'\2>2. | <a\3 d'\2 fis'\1>2.\fermata \bar "|."
}

bass = {
  \gChord | \dChord | \gChord | \dChord |
  \phraseBass
  \gChord | \dChord | \gChord | \dChord |
  \phraseBass
  fis,4\6 <fis\4 a\3>2 |       % F#m
  b,4\5 <b\3 d'\2>2 |          % Bm
  e,4\6 <g\3 b\2>2 |           % Em
  e,4\6 <b\3 d'\2 g'\1>2 |     % Em
  d4\4 <a\3 d'\2 f'\1>2 |      % Dm
  a,4\5 e2\4 |                 % Am
  d4\4 g2\3 | d4\4 g2\3 |
  d4\5 <e\4 a\3>2 | d4\5 <fis\4 a\3>2 |
  d4\4 <a\3 c'\2>2 | d4\4 a2\3 | d4\4 g2\3 |
  d4\5 <e\4 a\3>2 | d4\5 <fis\4 a\3>2 |
  e,4\6 <g\3 b\2>2 |           % Em
  fis,4\6 <a\3 cis'\2>2 |      % F#m
  b,4\5 fis2\4 |               % Bm
  e,4\6 <e\4 a\3>2 |           % A/E
  e,4\6 <fis\4 a\3>2 |         % F#m/E
  e,4\6 <b,\5 a\3 d'\2>4 <b\3 d'\2 g'\1>4 |
  a,2.\5 |                     % Am7
  d2.\4                        % D
}

\include "guitar-duo.ily"
