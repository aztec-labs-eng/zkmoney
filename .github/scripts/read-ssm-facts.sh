#!/usr/bin/env bash
# Print a target's published facts (SSM strings under <ssmPrefix>/facts/), one per line in
# argument order. One API call per fact so a missing one fails naming itself. With -o a MISSING
# fact prints NONE instead of failing (for facts younger than the tier's last apply — e.g. the
# config-service pair before the first apply that publishes them); auth/region errors still fail.
#
# Usage: read-ssm-facts.sh [-o] <target> <fact-key>...

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OPTIONAL=false
if [ "${1:-}" = "-o" ]; then OPTIONAL=true; shift; fi
TARGET="${1:?target required}"
shift
[ $# -gt 0 ] || { echo "at least one fact key required" >&2; exit 1; }

TARGET_FILE="${REPO_ROOT}/targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }

REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"

ERR="$(mktemp)"
trap 'rm -f "${ERR}"' EXIT

for key in "$@"; do
  if val="$(aws ssm get-parameter --region "${REGION}" --name "${PREFIX}/facts/${key}" \
    --query Parameter.Value --output text 2>"${ERR}")"; then
    echo "${val}"
  elif [ "${OPTIONAL}" = true ] && grep -q ParameterNotFound "${ERR}"; then
    echo NONE
  else
    echo "fact ${key} (${PREFIX}/facts/${key}): $(cat "${ERR}")" >&2
    exit 1
  fi
done
