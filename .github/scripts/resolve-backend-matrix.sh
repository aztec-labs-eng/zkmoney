#!/usr/bin/env bash
# Resolve the `services` dispatch input into the backend deploy matrix, one entry per service the
# tier actually runs. Build recipes come from packages/backend/images.json; the tier's service list
# comes from the facts bus, so no workflow carries its own copy of either. One matrix serves both the
# build and the roll fan-out — a service and its image are the same name.
#
# Reading the list needs credentials for the environment, which is why the resolving job assumes the
# deploy role like the jobs that follow it.
#
# Usage: TARGET=staging [REQUESTED=<csv>] resolve-backend-matrix.sh

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

: "${TARGET:?TARGET must be set}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

SERVICES="$("${HERE}/backend-services.sh" "${TARGET}" "${REQUESTED:-}")"
[ -n "${SERVICES}" ] || { echo "::error::${TARGET} runs no backend services"; exit 1; }

MATRIX="$(
  for svc in ${SERVICES}; do
    jq -ce --arg s "${svc}" \
      '.[$s] // error("no build recipe for \($s) in packages/backend/images.json")
       | {name: $s, kind: .kind, dir: .dir, entry: .entry}' packages/backend/images.json
  done | jq -sc .
)"

echo "matrix=${MATRIX}" >> "${GITHUB_OUTPUT}"
echo "::notice::${TARGET} services: $(echo "${SERVICES}" | paste -sd, -)"
