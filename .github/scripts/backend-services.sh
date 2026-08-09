#!/usr/bin/env bash
# Print the selected backend service names for a target, one per line. Empty selection =
# every service the target runs; an unknown name fails rather than silently no-oping.
#
# Usage: backend-services.sh <target-file> [csv-services]

set -euo pipefail

TARGET_FILE="${1:?target file required}"
REQUESTED="${2:-}"

if [ -z "${REQUESTED// /}" ]; then
  jq -r '.backend.services | keys[]' "${TARGET_FILE}"
  exit 0
fi

IFS=',' read -ra ASKED <<< "${REQUESTED}"
for raw in "${ASKED[@]}"; do
  s="$(echo "${raw}" | xargs)"
  [ -z "${s}" ] && continue
  jq -e --arg s "${s}" '.backend.services[$s]' "${TARGET_FILE}" >/dev/null ||
    { echo "unknown service '${s}' (valid: $(jq -r '.backend.services | keys | join(", ")' "${TARGET_FILE}"))" >&2; exit 1; }
  echo "${s}"
done
