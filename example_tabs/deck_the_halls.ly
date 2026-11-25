\version "2.24.0"
% Deck the Halls — traditional Welsh carol ("Nos Galan"). Public domain.
\header { title = "Deck the Halls" composer = "Traditional (Wales)" }
global = { \key f \major \time 4/4 \tempo 4 = 110 }
melody = {
  c'4. bes8 a4 g | f g a f | g8 a bes g a4. g8 | f4 e f2 |
  c'4. bes8 a4 g | f g a f | g8 a bes g a4. g8 | f4 e f2 |
  g4. a8 bes4 g | a4. bes8 c'4 g | a8 b c'4 d'8 e' f'4 | e'4 d' c'2 |
  c'4. bes8 a4 g | f g a f | d'8 d' d' d' c'4. bes8 | a4 g f2 \bar "|."
}
\include "guitar-solo.ily"
