\version "2.24.0"
% Happy Birthday to You — melody of "Good Morning to All" by Mildred J. Hill (1893).
% Public domain (melody; no lyrics included).
\header { title = "Happy Birthday to You" composer = "Mildred J. Hill (1859–1916)" }
global = { \key g \major \time 3/4 \tempo 4 = 100 \partial 4 }
melody = {
  d8. d16 |
  e4 d g | fis2 d8. d16 | e4 d a | g2 d8. d16 |
  d'4 b g | fis e c'8. c'16 | b4 g a | g2 \bar "|."
}
\include "guitar-solo.ily"
