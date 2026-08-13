#!/usr/bin/env bash
# Read published deployment facts for an environment, one value per line in the order asked. The
# facts bus is plain SSM strings, so this needs the CLI and nothing else — no marshalling, no jq
# beyond the two identity keys.
#
#   table="$(read-ssm-facts.sh staging deployments/table-name)"
#
#   # bash 3.2 has no mapfile; read the lines in order instead
#   { read -r bucket; read -r distribution; } < <(
#     read-ssm-facts.sh staging config-service/bucket config-service/distribution-id
#   )
#
# One API call per fact, deliberately: a missing fact then fails as itself
# (ParameterNotFound names the parameter) instead of being reordered out of a batch response.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_NAME="${1:?environment required}"
shift
[ $# -gt 0 ] || { echo "at least one fact key required" >&2; exit 1; }

ENV_FILE="${REPO_ROOT}/iac/deployment/envs/${ENV_NAME}.json"
[ -f "${ENV_FILE}" ] || { echo "unknown environment '${ENV_NAME}' (no ${ENV_FILE})" >&2; exit 1; }

REGION="$(jq -r .awsRegion "${ENV_FILE}")"
PREFIX="$(jq -r .ssmPrefix "${ENV_FILE}")"

for key in "$@"; do
  aws ssm get-parameter \
    --region "${REGION}" \
    --name "${PREFIX}/facts/${key}" \
    --query Parameter.Value --output text
done
