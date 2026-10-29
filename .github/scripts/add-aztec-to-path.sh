#!/usr/bin/env bash
# The ~/.aztec layout spreads binaries over four directories; miss one and aztec,
# nargo, bb or their node wrappers are silently absent from PATH.

set -euo pipefail

: "${GITHUB_PATH:?GITHUB_PATH not set — run inside GitHub Actions}"

{
  echo "${HOME}/.aztec/bin"
  echo "${HOME}/.aztec/current/bin"
  echo "${HOME}/.aztec/current/node_modules/.bin"
  echo "${HOME}/.aztec/current/internal-bin"
} >> "${GITHUB_PATH}"

"$(dirname "$0")/install-noir-compile-guard.sh"
