#!/usr/bin/env bash
# Terraform helpers for zk.money's Oxide periphery root, iac/oxide-periphery. It holds every service of a deploy target
# in one state, so each stage applies it with only its own release input and refuses a plan that changes anything
# outside its service (iac/oxide-periphery/services.md, "Release one service").
# shellcheck disable=SC2034

periphery_repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd -P)
periphery_project="$periphery_repo/iac/oxide-periphery"
# shellcheck source=bash/lib/targets.sh
source "$(dirname "${BASH_SOURCE[0]}")/targets.sh"

# periphery_init: initializes the root of the target that deploys TARGET_ENVIRONMENT, with the tier's state bucket and
# the target's state key.
periphery_init() {
  : "${TARGET_ENVIRONMENT:?TARGET_ENVIRONMENT is required}"
  [[ $TARGET_ENVIRONMENT =~ ^[a-z][a-z0-9-]{0,14}[a-z0-9]$ ]] || {
    echo 'TARGET_ENVIRONMENT must be a 2-16 character lowercase DNS label' >&2
    return 2
  }
  local bucket
  if resolved_periphery_selected "$TARGET_ENVIRONMENT"; then
    echo 'The permanent periphery Terraform root does not deploy playgrounds' >&2
    return 2
  fi
  periphery_target=$(target_field "$TARGET_ENVIRONMENT" target) || return 2
  periphery_tier=$(target_field "$TARGET_ENVIRONMENT" tier) || return 2
  # The tier's state bucket and the target's key (iac/oxide-periphery/README.md).
  case $periphery_tier in
    dev) bucket=zkmoney-tfstate-dev ;;
    staging) bucket=obsidion-tfstate-staging ;;
    prod) bucket=obsidion-tfstate-prod ;;
    *) echo "Unknown tier $periphery_tier" >&2; return 2 ;;
  esac
  if [[ -z ${TF_DATA_DIR:-} ]]; then
    TF_DATA_DIR=$(mktemp -d)
    export TF_DATA_DIR
  fi
  terraform -chdir="$periphery_project" init -lockfile=readonly -reconfigure -input=false \
    -backend-config="bucket=$bucket" \
    -backend-config="key=iac/envs/$periphery_target/oxide-periphery/terraform.tfstate" >&2
}

# periphery_plan VAR_FILE PLAN_FILE SCOPE... [-- TERRAFORM_ARG...]: plans the root with the release in VAR_FILE and
# fails when the plan changes an address that starts with none of the SCOPE prefixes.
periphery_plan() {
  local var_file plan scopes=() address scope allowed
  var_file=$(realpath "$1")
  plan=$2
  shift 2
  while [[ $# -gt 0 && $1 != -- ]]; do scopes+=("$1"); shift; done
  [[ ${1:-} != -- ]] || shift
  [[ ${#scopes[@]} -gt 0 ]] || { echo 'periphery_plan needs a scope' >&2; return 2; }
  terraform -chdir="$periphery_project" plan -input=false -lock-timeout=5m \
    -var="environment=$periphery_target" -var-file="$var_file" "$@" -out="$plan" >&2
  while read -r address; do
    allowed=false
    for scope in "${scopes[@]}"; do
      if [[ $address == "$scope"* ]]; then allowed=true; fi
    done
    $allowed || { echo "The plan changes $address, outside ${scopes[*]}" >&2; return 1; }
  done < <(terraform -chdir="$periphery_project" show -json "$plan" | jq -r '
    .resource_changes[]? | select(.change.actions != ["no-op"] and .change.actions != ["read"]) | .address')
}

periphery_apply() {
  terraform -chdir="$periphery_project" apply -input=false -lock-timeout=5m "$1" >&2
}

# periphery_output JQ_PATH FILE: writes one service's outputs in the shape that oxide's per-service roots gave,
# {name: {value}}, which the deployer's commands read. JQ_PATH runs through the root outputs' values, since
# terraform output -json wraps each root output as {sensitive, type, value}. An absent service writes {}.
periphery_output() {
  terraform -chdir="$periphery_project" output -json \
    | jq --arg path "$1" 'map_values(.value) | getpath($path | split(".")) // {} | with_entries(.value |= {value: .})' \
    > "$2"
}

# periphery_recorded NAME: the release that the root recorded for NAME, or null.
periphery_recorded() {
  aws ssm get-parameter \
    --name "$(target_path "$TARGET_ENVIRONMENT" factsPath)/release/$1" \
    --query Parameter.Value --output text 2>/dev/null || echo null
}
