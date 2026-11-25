\version "2.24.0"
% Greensleeves — traditional English tune, 16th century. Public domain.

\header {
  title = "Greensleeves"
  composer = "Traditional (England, 16th century)"
}

global = { \key a \minor \time 3/4 \tempo 4 = 96 \partial 4 }

melody = {
  a4 |
  c'2 d'4 | e'4. f'8 e'4 | d'2 b4 | g4. a8 b4 |
  c'2 a4 | a4. gis8 a4 | b2 gis4 | e2 a4 |
  c'2 d'4 | e'4. f'8 e'4 | d'2 b4 | g4. a8 b4 |
  c'4. b8 a4 | gis4. fis8 gis4 | a2. | a2. |
  g'2. | g'4. fis'8 e'4 | d'2 b4 | g4. a8 b4 |
  c'2 a4 | a4. gis8 a4 | b2 gis4 | e2. |
  g'2. | g'4. fis'8 e'4 | d'2 b4 | g4. a8 b4 |
  c'4. b8 a4 | gis4. fis8 gis4 | a2. ~ | a2 \bar "|."
}

bass = {
  r4 |
  a,2. | c2. | g,2. | e,2. | a,2. | f,2. | e,2. | e,2. |
  a,2. | c2. | g,2. | e,2. | a,2. | e,2. | a,2. | a,2. |
  c2. | c2. | g,2. | e,2. | a,2. | f,2. | e,2. | e,2. |
  c2. | c2. | g,2. | e,2. | a,2. | e,2. | a,2. | a,2
}

\include "guitar-duo.ily"
