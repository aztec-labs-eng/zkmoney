#!/usr/bin/env bash
# Per-environment terraform wrapper: keeps each environment's local terraform data (backend
# pointer, providers) in its own TF_DATA_DIR so several environments stay initialized side by
# side in one root, injects the right backend on init, and appends -var environment to the
# commands that take it. AWS_PROFILE defaults to zkmoney-<env> when unset; CI never uses this
# script.
#
# Usage:
#   iac/scripts/tf.sh <dev|staging|prod> <launch-campaign|zkmoney-app> <terraform args...>
#
#   iac/scripts/tf.sh staging launch-campaign init      # once per env per root
#   iac/scripts/tf.sh staging launch-campaign apply
#   iac/scripts/tf.sh dev launch-campaign plan
#   iac/scripts/tf.sh staging launch-campaign state list
#   iac/scripts/tf.sh dev launch-campaign output api_endpoint

set -euo pipefail

ENV="${1:-}"
ROOT="${2:-}"
shift 2 2>/dev/null || {
  echo "usage: tf.sh <dev|staging|prod> <launch-campaign|zkmoney-app> <terraform args...>" >&2
  exit 1
}

case "$ENV" in
  dev | staging | prod) ;;
  *)
    echo "unknown environment: $ENV (dev|staging|prod)" >&2
    exit 1
    ;;
esac

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
case "$ROOT" in
  launch-campaign)
    DIR="$REPO_ROOT/iac/$ROOT"
    KEY="iac/envs/$ENV/$ROOT/terraform.tfstate"
    ;;
  zkmoney-app)
    DIR="$REPO_ROOT/iac/zkmoney-app"
    KEY="iac/envs/$ENV/app/terraform.tfstate"
    ;;
  *)
    echo "unknown root: $ROOT (launch-campaign|zkmoney-app)" >&2
    exit 1
    ;;
esac

case "$ENV" in
  dev) BUCKET="zkmoney-tfstate-dev" ;;
  staging) BUCKET="obsidion-tfstate-staging" ;;
  prod) BUCKET="obsidion-tfstate-prod" ;;
esac

export TF_DATA_DIR=".terraform-$ENV"
export AWS_PROFILE="${AWS_PROFILE:-zkmoney-$ENV}"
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
    exec terraform "$CMD" -var "environment=$ENV" "$@"
    ;;
  *)
    exec terraform "$@"
    ;;
esac
