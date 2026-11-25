#!/bin/sh
# Build the PDF (notation + tab) and MIDI of every example from its LilyPond
# source. Needs LilyPond (https://lilypond.org; macOS: brew install lilypond).
# Usage: ./build.sh            all pieces
#        ./build.sh name.ly    one piece
set -e
cd "$(dirname "$0")"
for src in ${@:-*.ly}; do
  name="${src%.ly}"
  lilypond --loglevel=WARN "$src"
  mv -f "$name.midi" "$name.mid"
done
