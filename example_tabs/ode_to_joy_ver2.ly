\version "2.24.0"
% Ode to Joy (ver 2) — Ludwig van Beethoven, Symphony No. 9 (1824). Public domain.
% Same melody and fingering as ode_to_joy.ly, with a livelier bass: short notes
% on beats 1 and 3 alternating root and fifth, more chords (D, G, A, D/F#,
% A/E, A/C#) and small walk-ups into the next phrase. Melody on strings 1-3,
% bass on strings 4-6 (\1 .. \6 pick the string for the tab).

\header {
  title = "Ode to Joy (ver 2)"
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

% Bass under the A phrase: D | G A | D D/F#
bassA = {
  d4\4 r a,\5 r |
  g,4\6 r a,\5 r |
  d4\4 r fis,\6 r |
}

bass = {
  \bassA a,4\5 r e,\6 cis\5 |          % A  A/E, walking up to D
  \bassA a,4\5 r d\4 r |               % A  D
  a,4\5 r d\4 r |                      % A  D
  a,4\5 r d\4 r |                      % A  D
  a,4\5 r cis\5 r |                    % A  A/C#
  d4\4 r a,\5 b,8\5 cis\5 |            % D  A, walking up to D
  \bassA a,4\5 r d2\4 |                % A  D
}

\include "guitar-duo.ily"
