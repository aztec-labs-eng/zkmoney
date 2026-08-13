#!/usr/bin/env bash
# Print one published fact for an environment. The facts bus is plain SSM strings, so reading it
# needs no more than the CLI: ssm-fact.sh <env> <fact-key>
#
#   ssm-fact.sh staging deployments/table-name

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="${REPO_ROOT}/iac/deployment/envs/${1:?environment required}.json"
[ -f "${ENV_FILE}" ] || { echo "unknown environment '$1' (no ${ENV_FILE})" >&2; exit 1; }

aws ssm get-parameter \
  --region "$(jq -r .awsRegion "${ENV_FILE}")" \
  --name "$(jq -r .ssmPrefix "${ENV_FILE}")/facts/${2:?fact key required}" \
  --query Parameter.Value --output text
