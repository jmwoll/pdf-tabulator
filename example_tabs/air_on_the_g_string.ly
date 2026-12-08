\version "2.24.0"
% Air ("Air on the G String") — Johann Sebastian Bach, from the Orchestral
% Suite No. 3 in D major, BWV 1068 (c. 1730). Public domain.
%
% Fingerstyle arrangement in D major, standard tuning. The first-violin melody
% (stems up) is played an octave lower, on strings 1-3. Below it runs Bach's
% walking bass: where the melody holds a long note the bass keeps the
% original's octave leaps in eighths (low note, then the octave above, as in
% bar 1: D d C# c# B b A a); under the fast melody it walks in quarters. The
% violin's appoggiaturas are written out as plain notes (bar 2). Both halves
% are repeated (repeat signs, no 1st/2nd endings). \1 .. \6 pick the string.

\header {
  title = "Air on the G String"
  subtitle = "from Orchestral Suite No. 3, BWV 1068 — fingerstyle"
  composer = "Johann Sebastian Bach (1685–1750)"
}

global = { \key d \major \time 4/4 \tempo "Lento" 4 = 52 }

melody = {
  \repeat volta 2 {
    fis'1\1 ~ |
    fis'8\1 b'16\1 g'\1 e'\1 d'\2 cis'\2 d'\2 cis'4\2 b8\2 a\3 |
    a'2\1 ~ a'16\1 fis'\1 c'\2 b\2 e'\1 dis'\2 a'\1 g'\1 |
    g'2\1 ~ g'16\1 e'\1 b\2 a\3 d'\2 cis'\2 g'\1 fis'\1 |
    fis'4.\1 gis'16\1 a'\1 d'8\2 d'32\2 e'\1 fis'16\1 ~ fis'\1 e'\1 e'\1 d'\2 |
    cis'16\2 b\2 b32\2 cis'\2 d'16\2 ~ d'8\2 cis'16\2 b\2 a2\3 |
  }
  \repeat volta 2 {
    cis'4\2 ~ cis'16\2 d'32\2 cis'\2 b\2 cis'\2 a16\3 a'4.\1 c'8\2 |
    b8\2 b'\1 ~ b'16\1 a'\1 g'\1 fis'\1 g'4\1 ~ g'32\1 fis'\1 e'\1 d'\2 cis'16\2 b\2 |
    ais16\3 b\2 cis'8\2 ~ cis'16\2 d'\2 e'8\1 ~ e'16\1 fis'\1 g'8\1 ~ g'\1 fis'\1 |
    e'16\1 d'\2 cis'\2 b\2 cis'\2 d'32\2 e'\1 d'8\2 b2\2 |
    d'4\2 ~ d'16\2 fis'\1 e'\1 d'\2 b'4\1 ~ b'8\1 a'16\1 gis'\1 |
    fis'32\1 e'\1 a'16\1 a8\3 b8.\2 cis'32\2 d'\2 cis'8.\2 b16\2 a4\3 |
    d'4.\2 fis'16\1 e'\1 e'4.\1 g'16\1 fis'\1 |
    fis'4.\1 a'16\1 g'\1 g'2\1 |
    a4\3 ~ a16\3 cis'\2 e'\1 g'\1 g'\1 e'\1 fis'4\1 ~ fis'16\1 g'32\1 a'\1 |
    d'4\2 ~ d'16\2 fis'\1 a'\1 c''\1 b'4.\1 d'8\2 |
    cis'16\2 e'\1 g'4\1 b8\2 a\3 e'16\1 fis'32\1 g'\1 ~ g'16\1 fis'8\1 e'16\1 |
    d'32\2 cis'\2 b8\2 cis'16\2 d'8\2 cis'16\2 d'\2 d'2\2 |
  }
}

bass = {
  \repeat volta 2 {
    d8\4 d'\2 cis\5 cis'\2 b,\5 b\2 a,\5 a\3 |      % D  C#  B  A
    g,4\6 gis,\6 a,\5 g,\6 |                        % G  G#  A  G
    fis,8\6 fis\4 e,\6 e\4 dis4\4 b,\5 |            % F# E   D# B
    e,8\6 e\4 d\4 d'\2 cis4\5 a,\5 |                % E  D   C# A
    d8\4 d'\2 cis\5 cis'\2 b,4\5 gis,8\6 e,\6 |     % D  C#  B  G# E
    a,8\5 d\4 e\4 e,\6 a,2\5 |                      % A  D   E  A
  }
  \repeat volta 2 {
    a,8\5 a\3 g,4\6 fis,8\6 fis\4 e,\6 e\4 |        % A  G   F# E
    dis4\4 fis,8\6 b,\5 e,4\6 d\4 |                 % D# F# B  E  D
    cis4\5 b,\5 ais,8\5 b,\5 cis\5 ais,\5 |         % C# B   A# B C# A#
    b,8\5 g,\6 e,\6 fis,\6 b,4\5 a,\5 |             % B  G   E  F# B A
    gis,8\6 gis\3 fis,4\6 e,\6 d\4 |                % G# F#  E  D
    cis4\5 d8\4 e\4 a,4\5 g,\6 |                    % C# D E A  G
    fis,8\6 fis\4 g,\6 g\3 gis,\6 gis\3 a,\5 a\3 |  % F# G   G# A
    ais,8\5 ais\3 b,\5 b\3 e,\6 e\4 d\4 d'\2 |      % A# B   E  D
    cis8\5 cis'\2 a,\5 cis\5 d\4 d'\2 c\5 c'\2 |    % C# A C# D  C
    b,8\5 b\3 a,4\5 g\3 fis\4 |                     % B  A   G  F#
    e,8\6 e\4 d4\4 cis8\5 a,\5 d\4 g,\6 |           % E  D   C# A D G
    a,8\5 g\3 a,\5 a\3 d2\4 |                       % A7     D
  }
}

\include "guitar-duo.ily"
