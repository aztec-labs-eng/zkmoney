#!/usr/bin/env bash
# Resolve which registry slot to deploy into: always the checkout's CONTRACT_SERVICE_VERSION, which
# is the slot clients built from this commit read. There is deliberately no override at any layer —
# deploying into a slot no client reads produces addresses nothing can find, and the warning the
# override used to print was not a substitute for making it impossible.
#
# The resolved slot goes to STDOUT so a caller can capture it; human messages go to stderr, and
# GITHUB_ENV is written only when there is one. Runs the same on a workstation as in Actions.
#
# Usage: resolve-contract-slot.sh
set -euo pipefail

[ $# -eq 0 ] || { echo "resolve-contract-slot.sh takes no arguments (the slot is not overridable)" >&2; exit 1; }

CONSTANTS=packages/core/src/constants/index.ts
constant=$(sed -n 's/^export const CONTRACT_SERVICE_VERSION = "\(.*\)"$/\1/p' "${CONSTANTS}")

if [ -z "${constant}" ]; then
  echo "::error::CONTRACT_SERVICE_VERSION not found in ${CONSTANTS}" >&2
  exit 1
fi

echo "Using the checkout's CONTRACT_SERVICE_VERSION: ${constant}" >&2
echo "${constant}"
[ -z "${GITHUB_ENV:-}" ] || echo "SLOT_VERSION=${constant}" >> "${GITHUB_ENV}"
