#!/usr/bin/env bash
# Resolve the target's service selection into the image-build matrix [{image,dir,entry}].
# Service→image comes from targets/<target>.json (the per-target service table shared with
# deployctl); build recipes from packages/backend/images.json. Empty REQUESTED builds every
# image the target's services use; an unknown name or a filter matching nothing fails,
# because an empty matrix is a silently successful no-op fan-out rather than an error.
#
# Usage: TARGET=<target> [REQUESTED=<csv>] resolve-image-matrix.sh

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
: "${TARGET:?TARGET must be set}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "::error::unknown target '${TARGET}'"; exit 1; }

NAMES="$("${HERE}/backend-services.sh" "${TARGET_FILE}" "${REQUESTED:-}")"

MATRIX="$(printf '%s\n' ${NAMES} | jq -Rn --slurpfile svcs <(jq .backend.services "${TARGET_FILE}") \
  --slurpfile recipes packages/backend/images.json '
  [inputs | $svcs[0][.].image] | unique
  | map({image: ., dir: $recipes[0][.].dir, entry: $recipes[0][.].entry})
  | if any(.dir == null or .entry == null) then error("image missing from packages/backend/images.json") else . end
')"

echo "matrix=$(jq -c . <<< "${MATRIX}")" >> "${GITHUB_OUTPUT}"
echo "::notice::Building images: $(jq -r '[.[].image] | join(", ")' <<< "${MATRIX}")"
