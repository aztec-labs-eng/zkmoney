#!/usr/bin/env bash
# Print the backend services to act on, one per line: the tier's own list from the facts bus,
# narrowed by an optional CSV selection. An unknown name fails rather than silently no-oping.
#
# Usage: backend-services.sh <env> [csv-services]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_NAME="${1:?environment required}"
REQUESTED="${2:-}"

AVAILABLE="$("${HERE}/read-ssm-facts.sh" "${ENV_NAME}" backend/services | tr ',' '\n')"

if [ -z "${REQUESTED// /}" ]; then
  echo "${AVAILABLE}"
  exit 0
fi

IFS=',' read -ra ASKED <<< "${REQUESTED}"
for raw in "${ASKED[@]}"; do
  svc="$(echo "${raw}" | xargs)"
  [ -z "${svc}" ] && continue
  echo "${AVAILABLE}" | grep -qxF "${svc}" ||
    { echo "'${svc}' is not a service ${ENV_NAME} runs ($(echo "${AVAILABLE}" | paste -sd, -))" >&2; exit 1; }
  echo "${svc}"
done
