\version "2.24.0"
% Row, Row, Row Your Boat — traditional (published 1852). Public domain.
\header { title = "Row, Row, Row Your Boat" composer = "Traditional (1852)" }
global = { \key c \major \time 6/8 \tempo 4. = 60 }
melody = {
  c4. c4. | c4 d8 e4. | e4 d8 e4 f8 | g2. |
  c'8 c' c' g g g | e e e c c c | g4 f8 e4 d8 | c2. \bar "|."
}
\include "guitar-solo.ily"
