#!/bin/sh
# Generate random training pieces and render them with LilyPond.
# Needs LilyPond (macOS: brew install lilypond).
# Usage: ml/build_pieces.sh [COUNT] [SEED]   -> ml/data/pieces/*.{ly,json,pdf} + manifest.json
set -e
cd "$(dirname "$0")"
COUNT=${1:-300}
SEED=${2:-1}
OUT=data/pieces
mkdir -p "$OUT"
python3 gen_pieces.py "$OUT" "$COUNT" "$SEED"
cd "$OUT"
# Point-and-click links stay on (the default): their rectangles are the labels.
ls p"$(printf %02d "$SEED")"_*.ly | xargs -P 8 -n 4 lilypond --loglevel=ERROR
ls *.pdf | sed 's/\.pdf$//' | python3 -c 'import json,sys; print(json.dumps([l.strip() for l in sys.stdin]))' > manifest.json
echo "$(ls *.pdf | wc -l) pieces in ml/data/pieces"
