#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo 'usage: read_resolver_foundation OUTPUT_JSON' >&2
  exit 2
fi

: "${NAMES_RELEASE_BUCKET:?NAMES_RELEASE_BUCKET is required}"

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
source "$root/bash/lib/resolver_common.sh"
resolver_load_namespace
output_file=$1

umask 077
# A runtime update reads the bootstrapped foundation and never plans or applies it.
periphery_init
mkdir -p "$(dirname "$output_file")"
periphery_output resolver "$output_file"
jq -e --arg environment "$TARGET_ENVIRONMENT" --arg operator_id "$OPERATOR_ID" \
    '.environment.value == $environment and .operator_id.value == $operator_id and .bootstrap_instance_id.value == null and .secret_arns.value["db-app"]' \
    "$output_file" >/dev/null || {
  echo 'Deploy the resolver operator before updating its runtime.' >&2
  exit 1
}
node "$root/dist/cli.js" check_resolver_bootstrap "$output_file"
node "$root/dist/cli.js" verify_operator_bootstrap \
  "$NAMES_RELEASE_BUCKET" "$TARGET_ENVIRONMENT" "$OPERATOR_ID" "$output_file" \
  > "$(dirname "$output_file")/bootstrap-ref.json"
