#!/usr/bin/env bash
# Resolve which registry slot to deploy into. The checkout's CONTRACT_SERVICE_VERSION is the
# default because that is the slot clients built from this commit will read; an override is
# allowed but warned about, since nothing built here would read it.
#
# Usage: resolve-contract-slot.sh [version-override]

set -euo pipefail

: "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"

CONSTANTS=packages/core/src/constants/index.ts
constant=$(sed -n 's/^export const CONTRACT_SERVICE_VERSION = "\(.*\)"$/\1/p' "${CONSTANTS}")

if [ -z "${constant}" ]; then
  echo "::error::CONTRACT_SERVICE_VERSION not found in ${CONSTANTS}"
  exit 1
fi

v="${1:-}"
if [ -z "${v}" ]; then
  v="${constant}"
  echo "Using the checkout's CONTRACT_SERVICE_VERSION: ${v}"
elif [ "${v}" != "${constant}" ]; then
  echo "::warning::Slot override ${v} differs from the checkout's CONTRACT_SERVICE_VERSION (${constant}) — no client built from this commit reads this slot"
fi

echo "SLOT_VERSION=${v}" >> "${GITHUB_ENV}"
