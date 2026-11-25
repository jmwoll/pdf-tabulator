\version "2.24.0"
% Amazing Grace — hymn tune "New Britain" (1829). Public domain.

\header {
  title = "Amazing Grace"
  composer = "Traditional (tune \"New Britain\", 1829)"
}

global = { \key g \major \time 3/4 \tempo 4 = 80 \partial 4 }

melody = {
  d4 |
  g2 b8 g | b2 a4 | g2 e4 | d2 d4 |
  g2 b8 g | b2 a4 | d'2. ~ | d'2 b4 |
  d'4. b8 d' b | g2 d4 | e4. g8 g e | d2 d4 |
  g2 b8 g | b2 a4 | g2. ~ | g2 \bar "|."
}

bass = {
  r4 |
  g,2. | g,2. | c2. | g,2. | g,2. | a,2. | a,2. | a,2. |
  g,2. | g,2. | c2. | g,2. | g,2. | a,2. | g,2. | g,2
}

\include "guitar-duo.ily"
