#!/usr/bin/env bash
# Resolve which deployment slot to deploy into — the deploy salt's preimage, and the value every
# ContractService built from this commit stamps locally. The checkout's CONTRACT_SERVICE_VERSION
# is the default because that is the slot clients built from this commit read; an override is
# allowed but warned about, since nothing built here would read it.
#
# The resolved slot goes to STDOUT so a caller can capture it; the human messages go to stderr, and
# GITHUB_ENV is written only when there is one. Runs the same on a workstation as in Actions.
#
# Usage: resolve_contract_slot.sh [version-override]   (from the repository root)

set -euo pipefail

CONSTANTS=packages/core/src/constants/index.ts
constant=$(sed -n 's/^export const CONTRACT_SERVICE_VERSION = "\(.*\)"$/\1/p' "${CONSTANTS}")

if [ -z "${constant}" ]; then
  echo "::error::CONTRACT_SERVICE_VERSION not found in ${CONSTANTS}" >&2
  exit 1
fi

v="${1:-}"
if [ -z "${v}" ]; then
  v="${constant}"
  echo "Using the checkout's CONTRACT_SERVICE_VERSION: ${v}" >&2
elif [ "${v}" != "${constant}" ]; then
  echo "::warning::Slot override ${v} differs from the checkout's CONTRACT_SERVICE_VERSION (${constant}) — no client built from this commit reads this slot" >&2
fi

echo "${v}"
[ -z "${GITHUB_ENV:-}" ] || echo "SLOT_VERSION=${v}" >> "${GITHUB_ENV}"
