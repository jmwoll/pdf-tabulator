\version "2.24.0"
% When the Saints Go Marching In — traditional spiritual. Public domain.
\header { title = "When the Saints Go Marching In" composer = "Traditional" }
global = { \key c \major \time 4/4 \tempo 4 = 120 \partial 2. }
melody = {
  c'4 e' f' |
  g'1 ~ | g'4 c' e' f' | g'1 ~ | g'4 c' e' f' |
  g'2 e' | c' e' | d'1 ~ | d'4 e' e' d' |
  c'2. c'4 | e'2 g'4 g' | g'2 f' ~ | f'4 e' f' g' |
  e'2 c' | d' d' | c'1 \bar "|."
}
\include "guitar-solo.ily"
