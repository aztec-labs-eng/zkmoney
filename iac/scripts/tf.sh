#!/usr/bin/env bash
# Per-environment terraform wrapper: keeps each environment's local terraform data (backend
# pointer, providers) in its own TF_DATA_DIR so several environments stay initialized side by
# side in one root, injects the right backend on init, and appends -var environment to the
# commands that take it. AWS_PROFILE defaults to zkmoney-<env> when unset; CI never uses this
# script.
#
# Usage:
#   iac/scripts/tf.sh <dev|staging|prod> zkmoney-app <terraform args...>
#
#   iac/scripts/tf.sh staging zkmoney-app init      # once per env per root
#   iac/scripts/tf.sh staging zkmoney-app plan
#   iac/scripts/tf.sh staging zkmoney-app state list

set -euo pipefail

ENV="${1:-}"
ROOT="${2:-}"
shift 2 2>/dev/null || {
  echo "usage: tf.sh <dev|staging|prod> zkmoney-app <terraform args...>" >&2
  exit 1
}

source "$(dirname "${BASH_SOURCE[0]}")/../../packages/tooling/deployctl/bash/lib/target_common.sh"
load_target_env "${ENV}"
ENV="${TARGET_ENVIRONMENT}"

case "$ENV" in
  dev | staging | prod | playground) ;;
  *)
    echo "unknown environment: $ENV (dev|staging|prod)" >&2
    exit 1
    ;;
esac

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
case "$ROOT" in
  zkmoney-app)
    DIR="$REPO_ROOT/iac/zkmoney-app"
    KEY="iac/envs/$ENV/app/terraform.tfstate"
    ;;
  *)
    echo "unknown root: $ROOT (zkmoney-app)" >&2
    exit 1
    ;;
esac

case "$ENV" in
  dev) BUCKET="zkmoney-tfstate-dev" ;;
  staging) BUCKET="obsidion-tfstate-staging" ;;
  prod) BUCKET="obsidion-tfstate-prod" ;;
  playground) BUCKET="$(jq -r .stateBucket "${TARGET_FILE}")" ;;
esac

DIR="$REPO_ROOT/iac/$(jq -r .terraformRoot "${TARGET_FILE}")"
KEY="$(jq -r .stateKey "${TARGET_FILE}")"
export TF_VAR_service_domain="$(jq -r .domain "${TARGET_FILE}")"
export TF_VAR_enable_zkmoney_api="$(jq -r .zkmoneyApi "${TARGET_FILE}")"
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  export TF_VAR_deployment="${TARGET_DEPLOYMENT}"
  export TF_VAR_profile_generation="${MANIFEST_AZTEC_VERSION}"
  export TF_VAR_aws_account_id="$(jq -r .awsAccountId "${TARGET_FILE}")"
  export TF_VAR_aws_region="${AWS_REGION}"
  export TF_VAR_deployment_listener_priority="$(jq -r .listenerPriority "${TARGET_FILE}")"
fi
export TF_DATA_DIR=".terraform-${TARGET_PROFILE_PREFIX}"
default_profile="zkmoney-$ENV"
[ "$ENV" != playground ] || default_profile=zkmoney-dev
export AWS_PROFILE="${AWS_PROFILE:-$default_profile}"
cd "$DIR"

CMD="${1:-}"
case "$CMD" in
  init)
    shift
    # Providers come from the committed .terraform.lock.hcl. -upgrade is the one way past it:
    # follow it with iac/scripts/lock-providers.sh and commit the rewritten locks.
    export TF_CLI_ARGS_init=-lockfile=readonly
    for arg in "$@"; do
      case "$arg" in
        -upgrade | -upgrade=true) unset TF_CLI_ARGS_init ;;
      esac
    done
    exec terraform init -backend-config="bucket=$BUCKET" -backend-config="key=$KEY" "$@"
    ;;
  plan | apply | destroy | refresh | import | console)
    shift
    if [ "$ENV" = playground ]; then
      exec terraform "$CMD" "$@"
    fi
    exec terraform "$CMD" -var "environment=$ENV" "$@"
    ;;
  *)
    exec terraform "$@"
    ;;
esac
