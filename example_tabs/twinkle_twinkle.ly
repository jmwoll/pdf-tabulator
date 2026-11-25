\version "2.24.0"
% Twinkle, Twinkle, Little Star — French melody "Ah ! vous dirai-je, maman" (1761). Public domain.
\header { title = "Twinkle, Twinkle, Little Star" composer = "Traditional (France, 1761)" }
global = { \key c \major \time 4/4 \tempo 4 = 100 }
melody = {
  c'4 c' g' g' | a' a' g'2 | f'4 f' e' e' | d' d' c'2 |
  g'4 g' f' f' | e' e' d'2 | g'4 g' f' f' | e' e' d'2 |
  c'4 c' g' g' | a' a' g'2 | f'4 f' e' e' | d' d' c'2 \bar "|."
}
\include "guitar-solo.ily"
