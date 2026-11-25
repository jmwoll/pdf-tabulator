\version "2.24.0"
% Joy to the World — music after G. F. Handel, arranged by Lowell Mason (1839). Public domain.
\header { title = "Joy to the World" composer = "Lowell Mason (1792–1872), after G. F. Handel" }
global = { \key d \major \time 2/4 \tempo 4 = 100 }
melody = {
  d'4 cis'8. b16 | a4. g8 | fis4 e | d4. a8 | b4. b8 | cis'4. cis'8 | d'2 ~ |
  d'8 d' cis' b | a8. g16 fis8 d' | d' cis' b a | a8. g16 fis8 fis |
  fis8 fis fis fis16 g | a4. g16 fis | e8 e e e16 fis | g4. fis16 e |
  d8 d'4 b8 | a8. g16 fis8 g | fis4 e | d2 \bar "|."
}
\include "guitar-solo.ily"
