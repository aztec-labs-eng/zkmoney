#!/usr/bin/env bash
# add-aztec-to-path.sh — Append all Aztec binary directories to GITHUB_PATH.
#
# The ~/.aztec layout ships four binary directories; without all four,
# aztec, nargo, bb and their node-binary wrappers are not on PATH.
#
# Usage (from a workflow step, after install-aztec.sh):
#   - run: .github/scripts/add-aztec-to-path.sh
#
# Outputs (via GITHUB_PATH):
#   Appends ~/.aztec/bin, ~/.aztec/current/bin,
#   ~/.aztec/current/node_modules/.bin, ~/.aztec/current/internal-bin

set -euo pipefail

: "${GITHUB_PATH:?GITHUB_PATH not set — run inside GitHub Actions}"

{
  echo "${HOME}/.aztec/bin"
  echo "${HOME}/.aztec/current/bin"
  echo "${HOME}/.aztec/current/node_modules/.bin"
  echo "${HOME}/.aztec/current/internal-bin"
} >> "${GITHUB_PATH}"

echo "Aztec binary directories added to PATH"
