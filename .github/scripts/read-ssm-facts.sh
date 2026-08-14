#!/usr/bin/env bash
# Read published deployment facts for a target, one value per line in the order asked. The
# facts bus is plain SSM strings, so this needs the CLI and nothing else — no marshalling, no jq
# beyond the two identity keys.
#
#   # bash 3.2 has no mapfile; read the lines in order instead
#   { read -r bucket; read -r distribution; } < <(
#     read-ssm-facts.sh staging address-registry/bucket address-registry/distribution-id
#   )
#
# One API call per fact, deliberately: a missing fact then fails as itself
# (ParameterNotFound names the parameter) instead of being reordered out of a batch response.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TARGET="${1:?target required}"
shift
[ $# -gt 0 ] || { echo "at least one fact key required" >&2; exit 1; }

TARGET_FILE="${REPO_ROOT}/targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }

REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"

for key in "$@"; do
  aws ssm get-parameter \
    --region "${REGION}" \
    --name "${PREFIX}/facts/${key}" \
    --query Parameter.Value --output text
done
