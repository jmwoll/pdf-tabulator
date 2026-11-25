\version "2.24.0"
% Yankee Doodle — traditional, 18th century. Public domain.
\header { title = "Yankee Doodle" composer = "Traditional (18th century)" }
global = { \key g \major \time 2/4 \tempo 4 = 110 }
melody = {
  g8 g a b | g b a d | g g a b | g4 fis |
  g8 g a b | c' b a g | fis d e fis | g4 g |
  e8. fis16 e8 d | e fis g4 | d8. e16 d8 c | b,4 d |
  e8. fis16 e8 d | e fis g e | d g fis a | g4 g \bar "|."
}
\include "guitar-solo.ily"
