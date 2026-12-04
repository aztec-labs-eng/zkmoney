#!/usr/bin/env bash
# Steps 1 to 3 of the resolver's bring-up in iac/oxide-periphery (its README): apply the resolver with a bootstrap
# host, seed the resolver's secrets, migrate the database on the host, and apply again without the host. They run in
# one script, so no other run removes the host in between. The gateway release comes later (apply_resolver_runtime).
set -euo pipefail

[[ $# -eq 3 ]] || {
  echo 'usage: bootstrap_resolver_foundation VAR_FILE OUTPUT_JSON RUNTIME_VARS_JSON' >&2
  exit 2
}
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
# shellcheck source=bash/lib/resolver_common.sh
source "$root/bash/lib/resolver_common.sh"
resolver_load_namespace
var_file=$(realpath "$1")
output_file=$2
runtime_vars=$(realpath "$3")
[[ $(jq -er '.resolver.operator_id' "$var_file") == "$OPERATOR_ID" ]] || {
  echo "$var_file is not the release of $OPERATOR_ID" >&2
  exit 2
}
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
plan="$scratch/resolver.tfplan"

periphery_init
mkdir -p "$(dirname "$output_file")"
periphery_output resolver "$output_file"
if jq -e --arg environment "$TARGET_ENVIRONMENT" --arg id "$OPERATOR_ID" \
    '.environment.value == $environment and .operator_id.value == $id and
      .bootstrap_instance_id.value == null and .secret_arns.value["db-app"]' \
    "$output_file" >/dev/null; then
  if node "$root/dist/cli.js" check_resolver_bootstrap "$output_file" && \
    node "$root/dist/cli.js" verify_operator_bootstrap \
      "$NAMES_RELEASE_BUCKET" "$TARGET_ENVIRONMENT" "$OPERATOR_ID" "$output_file" \
      > "$(dirname "$output_file")/bootstrap-ref.json"; then
    echo 'Resolver foundation is already bootstrapped'
    exit 0
  fi
fi
# A recorded gateway stays: the release keeps it while the host migrates the database again.
release="$scratch/release.tfvars.json"
recorded=$(periphery_recorded resolver)
if jq -e --arg id "$OPERATOR_ID" '.operator_id == $id and .gateway != null' <<< "$recorded" >/dev/null; then
  jq -n --argjson resolver "$recorded" '{resolver: $resolver}' > "$release"
else
  cp "$var_file" "$release"
fi

publish_plan() {
  if [[ -n ${NAMES_PLAN_DIR:-} && -n ${NAMES_RELEASE_BUCKET:-} ]]; then
    mkdir -p "$NAMES_PLAN_DIR"
    cp "$plan" "$NAMES_PLAN_DIR/$1.tfplan"
    node "$root/dist/cli.js" publish_names_plan "$plan" "$NAMES_RELEASE_BUCKET" \
      "$TARGET_ENVIRONMENT" operator "$OPERATOR_ID" "$1" > "$NAMES_PLAN_DIR/$1-plan-ref.json"
  fi
}

periphery_plan "$release" "$plan" "${resolver_scopes[@]}" -- -var='resolver_bootstrap=true'
publish_plan foundation-bootstrap
periphery_apply "$plan"
periphery_output resolver "$output_file"
node "$root/dist/cli.js" seed_aws_params "$TARGET_ENVIRONMENT" \
  --unit "$OPERATOR_ID" --kind operator --secrets-only
bootstrap_instance=$(jq -er '.bootstrap_instance_id.value' "$output_file")
migration_command=$(bash "$root/bash/resolver/bootstrap_resolver_db.sh" "$output_file" "$runtime_vars")

periphery_plan "$release" "$plan" "${resolver_scopes[@]}"
publish_plan foundation-retire
periphery_apply "$plan"
periphery_output resolver "$output_file"
node "$root/dist/cli.js" check_resolver_bootstrap "$output_file"
node "$root/dist/cli.js" publish_operator_bootstrap "$output_file" \
  "$NAMES_RELEASE_BUCKET" "$TARGET_ENVIRONMENT" "$OPERATOR_ID" \
  "$bootstrap_instance" "$migration_command" > "$(dirname "$output_file")/bootstrap-ref.json"
