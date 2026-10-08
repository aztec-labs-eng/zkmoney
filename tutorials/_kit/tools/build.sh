#!/usr/bin/env bash
# Renders a tutorial folder into its final MP4 + preview + poster.
# Usage: bash tutorials/_kit/tools/build.sh tutorials/<name> [mobile]
set -euo pipefail
cd "$(dirname "$0")/../../.."
node tutorials/_kit/lib/render.mjs "$1" "${2:-}"
