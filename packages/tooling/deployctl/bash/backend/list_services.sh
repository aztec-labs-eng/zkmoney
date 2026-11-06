#!/usr/bin/env bash
# Print the backend services to act on, one per line: the tier's own list from the facts bus,
# narrowed by an optional CSV selection. An unknown name fails rather than silently no-oping.
#
# Usage: list_services.sh <target> [csv-services]

set -euo pipefail

DEPLOYCTL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TARGET="${1:?target required}"
REQUESTED="${2:-}"

AVAILABLE="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" backend/services | tr ',' '\n')"

if [ -z "${REQUESTED// /}" ]; then
  echo "${AVAILABLE}"
  exit 0
fi

IFS=',' read -ra ASKED <<< "${REQUESTED}"
for raw in "${ASKED[@]}"; do
  svc="$(echo "${raw}" | xargs)"
  [ -z "${svc}" ] && continue
  echo "${AVAILABLE}" | grep -qxF "${svc}" ||
    { echo "'${svc}' is not a service ${TARGET} runs ($(echo "${AVAILABLE}" | paste -sd, -))" >&2; exit 1; }
  echo "${svc}"
done
