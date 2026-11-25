\version "2.24.0"
% Twinkle, Twinkle, Little Star (Jazz Version) — chord-melody arrangement of the
% traditional French melody "Ah ! vous dirai-je, maman" (1761). Public domain.
%
% Every melody note is the top note of its own chord. Jazz ingredients: 6th,
% maj7, m7 and 13th chords, chromatic diminished passing chords (D#dim7,
% C#dim7), a backdoor dominant (Bb7), a ii-V-i into A minor with the
% "Hendrix" E7#9, altered dominants (A7b13, G7b9), and Ab13 sliding down a
% fret to G13. All voicings are standard guitar shapes; \1 .. \6 pick the
% string of every note (frets in the comments, low E string first).

\header {
  title = "Twinkle, Twinkle, Little Star"
  subtitle = "Jazz Version"
  composer = "Traditional (France, 1761)"
  arranger = "jazz chord-melody arr. for guitar"
  tagline = ##f
}

\paper {
  #(set-paper-size "a4")
  system-system-spacing.basic-distance = #20
}

global = { \key c \major \time 4/4 \tempo "Easy jazz" 4 = 90 }

% Voicings, named by chord and melody (top) note.
cSixC     = <c\5 e\4 a\3 c'\2>4              % C6        x3221x
amSevC    = <a,\5 e\4 g\3 c'\2>4             % Am7       x0201x
cMajSevG  = <c\5 b\3 e'\2 g'\1>4             % Cmaj7     x3x453
aSevG     = <a,\5 e\4 g\3 cis'\2 g'\1>4      % A7        x02023
dmSevA    = <d\4 c'\3 f'\2 a'\1>4            % Dm7       xx0565
disDimA   = <fis\4 c'\3 dis'\2 a'\1>4        % D#dim7    xx4545
emSevG    = <e,\6 b,\5 d\4 g\3 b\2 g'\1>4    % Em7       020003
aSevFlatThirteenF = <a,\5 g\3 cis'\2 f'\1>4  % A7b13     x0x021
dmSevF    = <d\4 a\3 c'\2 f'\1>4             % Dm7       xx0211
gThirteenE = <g,\6 f\4 b\3 e'\2>4            % G13       3x345x
cisDimE   = <cis\5 g\4 bes\3 e'\2>4          % C#dim7    x4535x
dmSevOverCD = <c\5 f\4 a\3 d'\2>4            % Dm7/C     x3323x
gSevD     = <g,\6 f\4 b\3 d'\2>4             % G7        3x343x
cSevG     = <c\5 e\4 bes\3 g'\1>4            % C7        x323x3
besSevF   = <bes,\5 aes\3 d'\2 f'\1>4        % Bb7       x1x131
cMajSevE  = <c\5 e\4 g\3 b\2 e'\1>4          % Cmaj7     x32000
aSevE     = <a,\5 e\4 g\3 cis'\2 e'\1>4      % A7        x02020
bmSevFlatFiveD = <b,\5 f\4 a\3 d'\2>4        % Bm7b5     x2323x
eSevSharpNineG = <e\5 gis\4 d'\3 g'\2>4      % E7#9      x7678x
amSevG    = <a,\5 e\4 g\3 c'\2 g'\1>4        % Am7       x02013
aesThirteenF = <aes,\6 ges\4 c'\3 f'\2>4     % Ab13      4x456x
gSevFlatNineD = <g,\6 f\4 aes\3 d'\2>4       % G7b9      3x313x

% Half-note versions of the chords held for two beats.
cSixCHalf = <c\5 e\4 a\3 c'\2>2
emSevGHalf = <e,\6 b,\5 d\4 g\3 b\2 g'\1>2
bmSevFlatFiveDHalf = <b,\5 f\4 a\3 d'\2>2
gSevFlatNineDHalf = <g,\6 f\4 aes\3 d'\2>2

% Melody: C C G G | A A G | F F E E | D D C  (A section)
sectionA = {
  \cSixC \amSevC \cMajSevG \aSevG |
  \dmSevA \disDimA \emSevGHalf |
  \aSevFlatThirteenF \dmSevF \gThirteenE \cisDimE |
}
% Melody: G G F F | E E D | G G F F | E E D  (B section)
sectionB = {
  \cMajSevG \cSevG \dmSevF \besSevF |
  \cMajSevE \aSevE \bmSevFlatFiveDHalf |
  \eSevSharpNineG \amSevG \dmSevF \aesThirteenF |
  \gThirteenE \cisDimE \gSevFlatNineDHalf |
}

music = {
  \sectionA \dmSevOverCD \gSevD \cSixCHalf |
  \sectionB
  \sectionA \dmSevOverCD \gSevD \cSixCHalf \bar "|."
}

chordSymbolsA = \chordmode {
  c4:6 a:m7 c:maj7 a:7 | d:m7 dis:dim7 e2:m7 | a4:7.13- d:m7 g:13 cis:dim7 |
}
chordSymbols = \chordmode {
  \chordSymbolsA d4:m7/c g:7 c2:6 |
  c4:maj7 c:7 d:m7 bes:7 | c:maj7 a:7 b2:m7.5- |
  e4:7.9+ a:m7 d:m7 aes:13 | g:13 cis:dim7 g2:7.9- |
  \chordSymbolsA d4:m7/c g:7 c2:6 |
}

% Jazz-style names where LilyPond's defaults are clumsy ("9 add13" -> "13",
% "7 add b13" -> "7b13"). Written for chords on C; they apply to any root.
jazzNames = {
  <c e g bes d' a'>1-\markup { \super "13" }
  <c e g bes aes'>1-\markup { \super { "7" \flat "13" } }
}
jazzExceptions = #(append (sequential-music-to-chord-exceptions jazzNames #t) ignatzekExceptions)

\score {
  <<
    \new ChordNames \with { chordNameExceptions = #jazzExceptions } { \chordSymbols }
    \new Staff \with { \omit StringNumber } << \clef "treble_8" \global \music >>
    \new TabStaff { \music }
  >>
  \layout { indent = 0 }
}

\score {
  \new Staff \with { midiInstrument = "electric guitar (jazz)" } << \global \music >>
  \midi { }
}
