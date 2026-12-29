# shellcheck shell=bash
# lib/common.sh: sourced first by every script. Loads env/$SWITCHOVER_TARGET.sh, checks it against the wallet's
# targets/<target>.json and derives every other name. Oxide calls go through ox_aws/ox_env (OX_PROFILE, OX_REGION) and
# zk.money calls through zk_aws/zk_env (ZK_PROFILE, ZK_REGION); no call falls back to a default profile or region.
# shellcheck disable=SC2034
set -euo pipefail
umask 077
export LC_ALL=C

die() { echo "$*" >&2; exit 1; }

SWITCHOVER_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
LIB=$SWITCHOVER_DIR/lib
[[ -n ${SWITCHOVER_TARGET:-} ]] || { echo "Set SWITCHOVER_TARGET to the env/<target>.sh to load, such as staging" >&2; exit 2; }
[[ -f $SWITCHOVER_DIR/env/$SWITCHOVER_TARGET.sh ]] || { echo "No env/$SWITCHOVER_TARGET.sh in $SWITCHOVER_DIR" >&2; exit 2; }
# shellcheck source=/dev/null
source "$SWITCHOVER_DIR/env/$SWITCHOVER_TARGET.sh"

# need NAME...: refuses a value that the env file leaves empty or TODO.
need() {
  local name
  for name in "$@"; do
    [[ -n ${!name:-} && ${!name} != TODO* ]] || { echo "$name is not set: see env/$SWITCHOVER_TARGET.sh" >&2; exit 2; }
  done
}
need TARGET TIER OXIDE_ENV ZK_PROFILE ZK_REGION ZK_ACCOUNT OX_PROFILE OX_REGION OX_ACCOUNT ETH_RPC_URL WALLET OXIDE WORK
[[ $TARGET == "$SWITCHOVER_TARGET" ]] || die "env/$SWITCHOVER_TARGET.sh sets TARGET=$TARGET"

# The wallet's deploy target must agree with the env file.
TARGET_FILE=$WALLET/targets/$TARGET.json
[[ -f $TARGET_FILE ]] || die "No $TARGET_FILE: set WALLET to an obsidion-wallet checkout"
target_field() { jq -er "$1" "$TARGET_FILE"; }
for check in ".tier=$TIER" ".awsAccountId=$ZK_ACCOUNT" ".awsRegion=$ZK_REGION" ".oxidePeriphery.oxideEnvironment=$OXIDE_ENV"; do
  [[ $(target_field "${check%%=*}") == "${check#*=}" ]] || die "targets/$TARGET.json has ${check%%=*} $(target_field "${check%%=*}"), not ${check#*=}"
done

# zk.money's names (iac/oxide-periphery, bash/lib/periphery_root.sh)
ZK_SSM_ROOT=$(target_field .ssmPrefix)
ZK_PREFIX=$ZK_SSM_ROOT/oxide-periphery/$TARGET/deploy
ZK_FACTS=$ZK_SSM_ROOT/facts/oxide-periphery/$TARGET
ZK_MANIFEST_BUCKET_FACT=$ZK_SSM_ROOT/facts/config-service/bucket
ZK_RECORDS_BUCKET=zkmoney-periphery-records-$TARGET-$ZK_ACCOUNT
case $TIER in
  dev) ZK_STATE_BUCKET=zkmoney-tfstate-dev ;;
  staging) ZK_STATE_BUCKET=obsidion-tfstate-staging ;;
  prod) ZK_STATE_BUCKET=obsidion-tfstate-prod ;;
  *) die "No Terraform state bucket for tier $TIER" ;;
esac
ZK_DOMAIN=$(target_field .domain)

# Oxide's names (Oxide's infra/root and deployer)
OX_PARAMS=/oxide/$OXIDE_ENV/deploy
OX_SECRETS=oxide/$OXIDE_ENV/shared
OX_SITE=$(target_field .oxidePeriphery.bridgeSite)
# The Oxide deployment that the app takes over; the dispatch's oxide_deployment.
OXIDE_DEPLOYMENT=${OXIDE_DEPLOYMENT:-${DEPLOYMENT_ID:-}}

# Tools, and the Aztec toolchain that the deploy workflow pins (forge, cast)
DEP=$WALLET/packages/tooling/l1-deployer
ZK_ETHERPLAN=$DEP/node_modules/etherplan/dist/cli.js
OX_ETHERPLAN=$OXIDE/node_modules/etherplan/dist/cli.js
WORKFLOW=$WALLET/.github/workflows/deploy-oxide-periphery.yml
AZTEC_VERSION=$(sed -n 's/^  AZTEC_VERSION: *\([0-9][^ ]*\).*/\1/p' "$WORKFLOW")
[[ -n $AZTEC_VERSION && -x $HOME/.aztec/versions/$AZTEC_VERSION/internal-bin/cast ]] ||
  die "No Aztec toolchain $AZTEC_VERSION in ~/.aztec/versions: run pnpm bootstrap in $WALLET"
export PATH=$HOME/.aztec/versions/$AZTEC_VERSION/internal-bin:$PATH
# The RPC must serve the target's chain. No message names the URL, which can carry a provider key.
chain=$(cast chain-id --rpc-url "$ETH_RPC_URL" 2> /dev/null) || die "ETH_RPC_URL does not answer"
[[ $chain == "$(target_field .l1ChainId)" ]] || die "ETH_RPC_URL serves chain $chain, not targets/$TARGET.json's $(target_field .l1ChainId)"

# The Etherplan scope of the deployment root
SCOPE_PROJECT=deployment
SCOPE_ENVIRONMENT=$OXIDE_ENV
SCOPE_LABEL=main
MAJOR_VERSION=${MAJOR_VERSION:-6}

export ETH_RPC_URL TARGET_ENVIRONMENT=$OXIDE_ENV DEPLOY_TARGET=$TARGET AWS_PAGER=""
unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_REGION AWS_DEFAULT_REGION AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
zk_aws() { aws --profile "$ZK_PROFILE" --region "$ZK_REGION" "$@"; }
ox_aws() { aws --profile "$OX_PROFILE" --region "$OX_REGION" "$@"; }
zk_env() { AWS_PROFILE=$ZK_PROFILE AWS_REGION=$ZK_REGION "$@"; }
ox_env() { AWS_PROFILE=$OX_PROFILE AWS_REGION=$OX_REGION "$@"; }

# check_accounts [zk] [ox]: refuses to go on unless the profile of each side a script uses reaches that side's account.
# With no argument it checks both. A script that reads only one side checks only that one, so it runs before the other
# side's profile exists.
check_accounts() {
  local side profile expected account
  (($#)) || set -- zk ox
  for side in "$@"; do
    case $side in
      zk) profile=$ZK_PROFILE expected=$ZK_ACCOUNT ;;
      ox) profile=$OX_PROFILE expected=$OX_ACCOUNT ;;
      *) die "check_accounts: no side $side" ;;
    esac
    account=$("${side}_aws" sts get-caller-identity --query Account --output text) || die "Profile $profile has no session"
    [[ $account == "$expected" ]] || die "Profile $profile reaches account $account, not $expected"
  done
}

# The deployment inputs that copy_params.sh copies and check_params.sh compares: vars, then environment secrets.
PARAM_VARS=(PORTAL_OWNER L1_DEPLOYERS DEPLOYMENT_MAX_SPEND_WEI NAME_OWNER DOMAIN_OWNER RESOLVER_OPERATOR AZTEC_NODE_URL)
PARAM_SECRETS=(L1_RPC_URL L1_VERIFICATION_RPC_URL AZTEC_NODE_API_KEY L1_DEPLOYER_PRIVATE_KEY L2_DEPLOYER_SECRET
  PORTAL_OWNER_KEYSTORE NAME_OWNER_KEYSTORE DOMAIN_OWNER_KEYSTORE RESOLVER_OPERATOR_KEYSTORE)
secret_name() { jq -er --arg n "$1" '.secrets[$n].secretName' "$WALLET/iac/oxide-periphery/env.json"; }
# secret_default NAME: the input the deployer falls back to when NAME is absent, or nothing.
secret_default() { jq -r --arg n "$1" '.secrets[$n].default // empty' "$WALLET/iac/oxide-periphery/env.json"; }
# ox_secret_has_value ID: whether Oxide's secret holds a current value. It reads the secret's metadata only.
ox_secret_has_value() {
  local current
  # shellcheck disable=SC2016
  current=$(ox_aws secretsmanager describe-secret --secret-id "$1" \
    --query 'length(VersionIdsToStages.* [?contains(@, `AWSCURRENT`)] || `[]`)' --output text 2> /dev/null) || return 1
  [[ $current =~ ^[0-9]+$ ]] && ((current > 0))
}

# extra_input NAME: the value that EXTRA_DISPATCH_INPUTS gives a workflow input, or nothing.
extra_input() {
  local pair
  local -a pairs=()
  read -ra pairs <<< "${EXTRA_DISPATCH_INPUTS:-}"
  for pair in "${pairs[@]}"; do
    if [[ ${pair%%=*} == "$1" ]]; then printf '%s' "${pair#*=}"; return 0; fi
  done
}

# rollup_version: the rollup of the bridge factory's seed, read the way the workflow's preflight reads it.
rollup_version() {
  local factory
  need UNIT_TAG
  factory=$(extra_input bridge_factory_id)
  factory=${factory:-bfc-$UNIT_TAG}
  if [[ $(jq -r .oxidePeriphery.sharedSeeds "$TARGET_FILE") == true ]]; then factory=${factory%-*}; fi
  jq -er .deployment.rollupVersion "$WALLET/vendor/oxide/environments/deployments/seeds/$OXIDE_ENV/bridge-factories/$factory.json"
}

# dispatch_inputs_json: this env's workflow_dispatch inputs, with publication plan, as records_preflight.sh runs them.
dispatch_inputs_json() {
  local inputs pair key
  local -a pairs=() extra=()
  need UNIT_TAG DEPLOYMENT_ID OPERATOR_ID OXIDE_DEPLOYMENT
  inputs=$(jq -n --arg target "$TARGET" --arg tag "$UNIT_TAG" --arg oxide "$OXIDE_DEPLOYMENT" --arg features "${FEATURES:-}" '{
    target: $target, unit_tag: $tag, oxide_deployment: $oxide, bridge_factory_id: "", bridge_ids: "",
    forwarding_table_id: "", deployment_id: "", channel_id: "", accounts_id: "", name_core_id: "", operator_id: "",
    features: $features, publication: "plan", version_bump: "patch", oxide_manifest_sha256: ""}')
  [[ $DEPLOYMENT_ID == "dep-$UNIT_TAG" ]] || pairs+=("deployment_id=$DEPLOYMENT_ID")
  [[ $OPERATOR_ID == "rop-$UNIT_TAG" ]] || pairs+=("operator_id=$OPERATOR_ID")
  read -ra extra <<< "${EXTRA_DISPATCH_INPUTS:-}"
  pairs+=("${extra[@]}")
  for pair in "${pairs[@]}"; do
    key=${pair%%=*}
    case $key in
      bridge_factory_id | bridge_ids | forwarding_table_id | deployment_id | channel_id | accounts_id | name_core_id | operator_id) ;;
      *) die "EXTRA_DISPATCH_INPUTS names $key, which is not an optional unit input of the workflow" ;;
    esac
    inputs=$(jq --arg k "$key" --arg v "${pair#*=}" '.[$k] = $v' <<< "$inputs")
  done
  printf '%s\n' "$inputs"
}

# plan_with_retry LOG_PREFIX COMMAND...: runs an Etherplan plan command, and runs it again up to twice when it stops on
# a conflict, which a transient chain read can cause. Fails on any other error.
plan_with_retry() {
  local prefix=$1 attempt log
  shift
  for attempt in 1 2 3; do
    log=$prefix-$attempt.log
    if "$@" > "$log" 2>&1; then
      echo "plan attempt $attempt: $(grep -hE '^Plan (complete|blocked)' "$log" | head -1)"
      return 0
    fi
    if ! grep -q 'conflict' "$log" || ((attempt == 3)); then
      tail -5 "$log" >&2
      die "The plan failed on attempt $attempt; see $log"
    fi
    echo "plan attempt $attempt stopped on a conflict, retrying: $(grep -m1 'conflict' "$log" | cut -c1-200)"
  done
}

# plan_counts PLAN_JSON: the plan's actions and their counts. plan_all_reuse PLAN_JSON: fails unless all are reuse.
plan_counts() { jq -r '[.resources[].action] | group_by(.) | map("\(.[0]) \(length)") | join(", ")' "$1"; }
plan_all_reuse() { [[ $(jq '[.resources[] | select(.action != "reuse")] | length' "$1") == 0 ]]; }

# Every script writes under $WORK/<script name>/ and keeps its console output there.
mkdir -p "$WORK"
chmod 700 "$WORK"
SCRIPT=$(basename "$0" .sh)
OUT=$WORK/$SCRIPT
mkdir -p "$OUT"
# The console and its log show the RPC URL as <ETH_RPC_URL>, because a tool's error message can quote it.
exec > >(perl -pe 'BEGIN { $| = 1; $u = $ENV{ETH_RPC_URL} } s/\Q$u\E/<ETH_RPC_URL>/g if length $u' | tee -a "$OUT/$SCRIPT.log") 2>&1
echo "== $SCRIPT${*:+ $*} (target $TARGET, $(date -u +%Y-%m-%dT%H:%M:%SZ))"
