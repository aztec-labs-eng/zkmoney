#!/usr/bin/env bash
# Resolve the target's service selection into the ECS roll matrix [{name,image,kind}] from
# targets/<target>.json (the per-target service table shared with deployctl). `kind`
# decides what ecs-roll.sh does per entry: a service is registered then updated and waited
# on, a scheduled task is only registered. Empty REQUESTED rolls everything; an unknown
# name fails rather than silently no-oping.
#
# Usage: TARGET=<target> [REQUESTED=<csv>] resolve-roll-matrix.sh

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
: "${TARGET:?TARGET must be set}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "::error::unknown target '${TARGET}'"; exit 1; }

NAMES="$("${HERE}/backend-services.sh" "${TARGET_FILE}" "${REQUESTED:-}")"

MATRIX="$(printf '%s\n' ${NAMES} | jq -Rnc --slurpfile svcs <(jq .backend.services "${TARGET_FILE}") \
  '[inputs | {name: ., image: $svcs[0][.].image, kind: $svcs[0][.].kind}]')"

echo "matrix=${MATRIX}" >> "${GITHUB_OUTPUT}"
