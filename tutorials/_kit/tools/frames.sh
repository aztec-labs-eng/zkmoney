#!/usr/bin/env bash
# Pulls review frames out of a built tutorial video.
# Usage: bash tutorials/_kit/tools/frames.sh tutorials/<name> [--every N] [--at T1,T2,...]
# Writes JPGs to <name>/review/ (gitignored).
set -euo pipefail
cd "$(dirname "$0")/../../.."
exec node tutorials/_kit/lib/frames.mjs "$@"
