\version "2.24.0"
% London Bridge Is Falling Down — traditional English nursery rhyme. Public domain.
\header { title = "London Bridge Is Falling Down" composer = "Traditional (England)" }
global = { \key c \major \time 4/4 \tempo 4 = 110 }
melody = {
  g'4. a'8 g'4 f' | e' f' g'2 | d'4 e' f'2 | e'4 f' g'2 |
  g'4. a'8 g'4 f' | e' f' g'2 | d'2 g' | e'4 c'2. \bar "|."
}
\include "guitar-solo.ily"
