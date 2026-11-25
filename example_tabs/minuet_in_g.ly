\version "2.24.0"
% Minuet in G (BWV Anh. 114) — Christian Petzold, from the Notebook for
% Anna Magdalena Bach (1725). Public domain.

\header {
  title = "Minuet in G"
  composer = "Christian Petzold (1677–1733)"
}

global = { \key g \major \time 3/4 \tempo 4 = 100 }

melody = {
  d'4 g8 a b c' | d'4 g g | e'4 c'8 d' e' fis' | g'4 g g |
  c'4 d'8 c' b a | b4 c'8 b a g | fis4 g8 a b g | a2. |
  d'4 g8 a b c' | d'4 g g | e'4 c'8 d' e' fis' | g'4 g g |
  c'4 d'8 c' b a | b4 c'8 b a g | a4 b8 a g fis | g2. \bar "|."
}

bass = {
  g,2. | g,2. | c2. | g,2. | c2. | g,2. | a,2. | a,2. |
  g,2. | g,2. | c2. | g,2. | c2. | g,2. | a,2. | g,2. |
}

\include "guitar-duo.ily"
