#!/usr/bin/env bash
# Resolve which registry slot to deploy into. The checkout's CONTRACT_SERVICE_VERSION is the
# default because that is the slot clients built from this commit will read; an override is
# allowed but warned about, since nothing built here would read it.
#
# Usage: resolve-contract-slot.sh [version-override]
#        Inside Actions the slot lands in GITHUB_ENV as SLOT_VERSION; without GITHUB_ENV it
#        prints to stdout (diagnostics go to stderr) for script callers like contracts-deploy.sh.

set -euo pipefail

CONSTANTS=packages/core/src/constants/index.ts
constant=$(sed -n 's/^export const CONTRACT_SERVICE_VERSION = "\(.*\)"$/\1/p' "${CONSTANTS}")

if [ -z "${constant}" ]; then
  echo "::error::CONTRACT_SERVICE_VERSION not found in ${CONSTANTS}"
  exit 1
fi

v="${1:-}"
if [ -z "${v}" ]; then
  v="${constant}"
  echo "Using the checkout's CONTRACT_SERVICE_VERSION: ${v}" >&2
elif [ "${v}" != "${constant}" ]; then
  echo "::warning::Slot override ${v} differs from the checkout's CONTRACT_SERVICE_VERSION (${constant}) — no client built from this commit reads this slot" >&2
fi

if [ -n "${GITHUB_ENV:-}" ]; then
  echo "SLOT_VERSION=${v}" >> "${GITHUB_ENV}"
else
  echo "${v}"
fi
