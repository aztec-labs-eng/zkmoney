#!/usr/bin/env bash
# Builds Noir packages with default.nix, in Docker, and writes each one's artifacts to <dir>/target.
#   build.sh SPEC   SPEC: JSON list of { dir, args } (see default.nix)
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/docker.sh"

repo="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
out="$(mktemp)"
trap 'rm -f "$out"' EXIT
nix_container build "$1" >"$out"
tar -x -m -C "$repo" -f "$out"
