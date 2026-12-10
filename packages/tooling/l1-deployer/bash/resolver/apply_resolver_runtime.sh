#!/usr/bin/env bash
# Step 4 of the resolver's bring-up, and every later gateway release: applies the resolver release of
# iac/oxide-periphery with its gateway.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo 'usage: apply_resolver_runtime GATEWAY_JSON IMAGE_JSON OUTPUT_JSON' >&2
  exit 2
fi

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
# shellcheck source=bash/lib/resolver_common.sh
source "$root/bash/lib/resolver_common.sh"
resolver_load_namespace
gateway_file=$(realpath "$1")
image_file=$(realpath "$2")
output_file=$3
digest=$(jq -er '.digest' "$image_file")
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'Invalid image digest' >&2; exit 1; }

umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
plan="$scratch/runtime.tfplan"
jq --arg id "$OPERATOR_ID" --arg digest "$digest" \
  '{resolver: {operator_id: $id, gateway: ({image_digest: $digest} + .)}}' "$gateway_file" > "$scratch/release.tfvars.json"

periphery_init
periphery_plan "$scratch/release.tfvars.json" "$plan" "${resolver_scopes[@]}" -- "${resolver_scopes[@]/#/-target=}"
if [[ -n ${NAMES_PLAN_DIR:-} && -n ${NAMES_RELEASE_BUCKET:-} ]]; then
  mkdir -p "$NAMES_PLAN_DIR"
  cp "$plan" "$NAMES_PLAN_DIR/runtime.tfplan"
  node "$root/dist/cli.js" publish_names_plan "$plan" "$NAMES_RELEASE_BUCKET" \
    "$TARGET_ENVIRONMENT" operator "$OPERATOR_ID" runtime > "$NAMES_PLAN_DIR/runtime-plan-ref.json"
fi
periphery_apply "$plan"

mkdir -p "$(dirname "$output_file")"
periphery_output resolver "$output_file"
