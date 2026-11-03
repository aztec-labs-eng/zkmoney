#!/usr/bin/env bash
# Renders a tutorial folder into its final MP4 + preview + poster.
# Usage: bash tutorials/_kit/tools/build.sh tutorials/<name> [mobile]
set -euo pipefail
cd "$(dirname "$0")/../../.."
DIR="${1%/}"

if [ -f "$DIR/film.mjs" ]; then
  # Film-style tutorials composite per-side captures (.frames-<side>/small).
  # Regenerate the small frames only when missing — re-run capture.mjs to refresh.
  for frames in "$DIR"/.frames-*/; do
    [ -d "$frames" ] || continue
    [ -d "${frames}small" ] && continue
    mkdir -p "${frames}small"
    for f in "$frames"f*.jpg; do
      [ -e "$f" ] || continue
      ffmpeg -loglevel error -y -i "$f" -vf scale=780:-2 -q:v 2 "${frames}small/$(basename "$f")"
    done
  done
  exec node "$DIR/film.mjs" "${2:-}"
elif [ -f "$DIR/render.mjs" ]; then
  exec node "$DIR/render.mjs" "${2:-}"
fi
exec node tutorials/_kit/lib/render.mjs "$DIR" "${2:-}"
