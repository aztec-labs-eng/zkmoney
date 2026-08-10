#!/usr/bin/env bash
# Resolve the `services` dispatch input into the ECS roll matrix. `kind` decides what
# ecs-roll.sh does per entry: a service is registered then updated and waited on, a
# scheduled task is only registered.
#
# SERVICES is jq program text so entries deferred out of a tier can stay #-commented.
#
# Usage: SERVICES=… [VALID_HINT=…] REQUESTED=<csv> resolve-roll-matrix.sh

set -euo pipefail

: "${SERVICES:?SERVICES must be set}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"
REQUESTED="${REQUESTED:-}"

ALL=$(jq -nc "${SERVICES}")

if [ -z "${REQUESTED// /}" ]; then
  echo "matrix=${ALL}" >> "${GITHUB_OUTPUT}"
  exit 0
fi

ASKED=$(jq -Rc 'split(",") | map(sub("^\\s+"; "") | sub("\\s+$"; ""))' <<< "${REQUESTED}")
FILTERED=$(jq -c --argjson asked "${ASKED}" '[.[] | select(.name as $n | $asked | index($n))]' <<< "${ALL}")

if [ "$(jq 'length' <<< "${FILTERED}")" = "0" ]; then
  valid=$(jq -r '[.[].name] | join(", ")' <<< "${ALL}")
  echo "::error::No matching services in '${REQUESTED}'. Valid: ${valid}${VALID_HINT:+ (${VALID_HINT})}"
  exit 1
fi

echo "matrix=${FILTERED}" >> "${GITHUB_OUTPUT}"
