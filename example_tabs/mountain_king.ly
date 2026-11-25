\version "2.24.0"
% In the Hall of the Mountain King (opening) — Edvard Grieg, Peer Gynt (1875). Public domain.
\header { title = "In the Hall of the Mountain King" subtitle = "opening" composer = "Edvard Grieg (1843–1907)" }
global = { \key b \minor \time 4/4 \tempo 4 = 100 }
phrase = {
  b8 cis' d' e' fis' d' fis'4 | eis'8 cis' eis'4 e'8 c' e'4 |
  b8 cis' d' e' fis' d' fis' b' | a' fis' d' fis' a'2 |
}
melody = { \phrase \phrase \bar "|." }
\include "guitar-solo.ily"
