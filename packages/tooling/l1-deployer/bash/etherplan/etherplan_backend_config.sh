#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 2 ]] || { echo 'usage: etherplan_backend_config PROJECT WORKSPACE' >&2; exit 2; }
project=$1
workspace=$2
backend_environment=${TARGET_ENVIRONMENT:-$workspace}
[[ $project =~ ^[a-z][a-z0-9-]*$ && $workspace =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ &&
   $backend_environment =~ ^[a-z][a-z0-9-]*$ ]] || {
  echo 'Invalid Etherplan project, workspace, or backend environment' >&2
  exit 2
}
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
config="$root/etherplan/.backend/$backend_environment.json"
if [[ ! -f $config ]]; then
  [[ ${ETHERPLAN_REQUIRE_BACKEND:-0} != 1 ]] || {
    echo "Missing Etherplan backend config: $config" >&2
    exit 2
  }
  exit 0
fi

# The backend file gives the region and confirmations. The facts of the target's iac/oxide-periphery root give the
# Etherplan table, bucket and KMS key.
# shellcheck source=bash/lib/targets.sh
source "$root/bash/lib/targets.sh"
facts="$(target_path "$backend_environment" factsPath)/etherplan" || {
  echo "No deploy target for $backend_environment" >&2
  exit 2
}
region=$(jq -er '.region' "$config")
fact() {
  aws ssm get-parameter --region "$region" --name "$facts/$1" --query Parameter.Value --output text
}
resolved=$(jq --arg tableName "$(fact table)" --arg bucket "$(fact bucket)" --arg kmsKeyId "$(fact kms-key-arn)" \
  '. + {tableName: $tableName, bucket: $bucket, kmsKeyId: $kmsKeyId}' "$config")

output="$root/etherplan/$project/.etherplan/$workspace/backend.json"
mkdir -p "$(dirname "$output")"
if ! jq -e --arg project "$project" --arg environment "$workspace" '
  select((.region | type) == "string" and (.region | startswith("REPLACE_") | not)
    and (.tableName | type) == "string" and (.tableName | startswith("REPLACE_") | not)
    and (.bucket | type) == "string" and (.bucket | startswith("REPLACE_") | not)
    and (.kmsKeyId | type) == "string" and (.kmsKeyId | startswith("REPLACE_") | not)
    and (.confirmations | type) == "number" and .confirmations > 0
    and .confirmations == (.confirmations | floor))
  | {kind:"aws", region, tableName, bucket, kmsKeyId, confirmations,
     scope:{project:$project, environment:$environment, label:(.label // "main")}}
' <<< "$resolved" > "$output"; then
  echo "Incomplete Etherplan backend config: $config" >&2
  exit 2
fi
printf '%s\n' "$output"
