#!/usr/bin/env sh
set -eu

HERE="$(cd "$(dirname "$0")/.." && pwd)"
NARGO_BIN="$(node "$HERE/scripts/noir/build-compiler.mjs")"
export NARGO_BIN
exec sh "$HERE/scripts/build-circuits.sh"
