#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/deploy_common.sh"
source "${DEPLOYCTL}/bash/lib/playground_release.sh"

digest() { sha256sum "$1" | cut -d ' ' -f1; }

dispatch() {
  [[ "${DEPLOYMENT:-}" =~ ^[a-z]([a-z0-9-]{0,6}[a-z0-9])?$ ]] || die "Invalid playground name"
  [[ "${GITHUB_REF:-}" == refs/heads/* ]] || die "Playground deployment requires a branch"
  case "${OPERATION:-}" in
    legacy)
      [ -n "${LEGACY_URL:-}" ] && [ -n "${LEGACY_PORTAL:-}" ] ||
        die "Legacy deploy requires oxide_manifest_url and oxide_portal"
      ;;
    wallet-only|prepare)
      [ "${GITHUB_REF}" = refs/heads/main ] || die "${OPERATION} requires reviewed main"
      [ -z "${LEGACY_URL:-}${LEGACY_PORTAL:-}${NODE_OVERRIDE:-}${ARCHIVE_OVERRIDE:-}" ] ||
        die "Legacy manifest and node overrides are not accepted in ${OPERATION}"
      ;;
    activate|relayer-only|teardown|recreate|migrate)
      die "${OPERATION} is unavailable: protected owner apply, relayer activation and recovery are not wired"
      ;;
    *) die "Unknown playground operation" ;;
  esac
  if [ "${OPERATION}" != prepare ]; then
    [ -z "${BRIDGE_URL:-}${BRIDGE_DEPLOYMENT:-}${BRIDGE_PORTAL:-}" ] ||
      die "Bridge selection is only accepted in prepare"
    return 0
  fi

  local out="$1" file hash account args
  file="${out}/plyg-${DEPLOYMENT}.json"
  args=(--bridge-manifest-url "${BRIDGE_URL:?bridge_manifest_url is required}" --relayer "${RELAYER:-shared}")
  [ -z "${BRIDGE_DEPLOYMENT:-}" ] || args+=(--deployment-id "${BRIDGE_DEPLOYMENT}")
  [ -z "${BRIDGE_PORTAL:-}" ] || args+=(--primary-portal "${BRIDGE_PORTAL}")
  node "${DEPLOYCTL}/src/target/write_resolved_target.ts" "playground/${DEPLOYMENT}" "${file}" "${args[@]}"
  hash="$(digest "${file}")"
  account="$(jq -er '.destination.awsAccountId | select(test("^[0-9]{12}$"))' "${file}")"
  printf 'sha256=%s\n' "${hash}" >> "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
  printf 'prepare-role=arn:aws:iam::%s:role/github-actions-plyg-prepare\n' "${account}" >> "${GITHUB_OUTPUT}"
}

load_source() {
  [[ "${DEPLOYMENT:-}" =~ ^[a-z]([a-z0-9-]{0,6}[a-z0-9])?$ ]] || die "Invalid playground name"
  local source_dir snapshot
  source_dir="$(realpath "$1")"
  export TARGET_ENVIRONMENT="plyg-${DEPLOYMENT}"
  export PERIPHERY_RESOLVED_TARGET="${source_dir}/${TARGET_ENVIRONMENT}.json"
  [[ "${SOURCE_SHA256:-}" =~ ^[0-9a-f]{64}$ ]] &&
    [ "$(digest "${PERIPHERY_RESOLVED_TARGET}")" = "${SOURCE_SHA256}" ] ||
    die "Resolved target does not match the source job's digest"
  BRIDGE_SHA256="$(jq -er '.source.snapshot.sha256 | select(test("^[0-9a-f]{64}$"))' "${PERIPHERY_RESOLVED_TARGET}")"
  snapshot="bridge-${BRIDGE_SHA256}.json"
  [ "$(jq -er '.source.snapshot.file' "${PERIPHERY_RESOLVED_TARGET}")" = "${snapshot}" ] &&
    [ "$(digest "${source_dir}/${snapshot}")" = "${BRIDGE_SHA256}" ] ||
    die "Bridge snapshot does not match the resolved target"
}

periphery() {
  node "${REPO_ROOT}/packages/tooling/l1-deployer/dist/cli.js" "$@"
}

prepare() (
  local receipt="$2" account facts bucket context work plan_sha recipe_sha
  load_source "$1"
  context="$(periphery periphery_context destination "${TARGET_ENVIRONMENT}")"
  export AWS_REGION="$(jq -er .region <<< "${context}")"
  account="$(jq -er .accountId <<< "${context}")"
  [ "$(aws sts get-caller-identity --query Account --output text)" = "${account}" ] ||
    die "Prepare requires the playground AWS account"
  facts="$(aws ssm get-parameter --name /obsidion/plyg/facts/foundation --query Parameter.Value --output text)"
  bucket="obsidion-plyg-manifest-${account}"
  jq -e --arg bucket "${bucket}" '.catalog_bucket == $bucket and .manifest_bucket == $bucket' <<< "${facts}" >/dev/null ||
    die "Unexpected playground catalog or manifest bucket"

  if [ "$(jq -er .policy.relayer "${PERIPHERY_RESOLVED_TARGET}")" = shared ]; then
    periphery relayer_playground_check_reservation
  fi
  mkdir -p "${REPO_ROOT}/.deploy-state"
  work="$(mktemp -d "${REPO_ROOT}/.deploy-state/playground-prepare.XXXXXX")"
  trap 'rm -rf -- "${work}"' EXIT
  periphery plan_playground_root "${work}" "${bucket}"
  plan_sha="$(digest "${REPO_ROOT}/packages/tooling/l1-deployer/etherplan/deployment/.etherplan/${TARGET_ENVIRONMENT}/plan.json")"
  recipe_sha="$(jq -er '.varFileSha256 | select(test("^[0-9a-f]{64}$"))' "${work}/inputs.json")"
  jq -n --arg scope "${TARGET_ENVIRONMENT}" --arg commit "$(git rev-parse HEAD)" \
    --arg source "${SOURCE_SHA256}" --arg snapshot "${BRIDGE_SHA256}" --arg plan "${plan_sha}" --arg recipe "${recipe_sha}" \
    '{stage: "dry-plan-only", scope: $scope, sourceCommit: $commit, targetSha256: $source,
      bridgeSha256: $snapshot, recipeSha256: $recipe, planSha256: $plan}' > "${receipt}"
)

relayer_plan() (
  load_source "$1"
  periphery relayer_playground_reconcile "$2" --plan
)

wallet_only() (
  [ "$#" -eq 2 ] && [ "$1" = --target ] || die "Usage: deployctl playground wallet-only --target playground/<name>"
  unset PLAYGROUND_WALLET_INPUT PLAYGROUND_APP_ACCOUNT_FACTORY PLAYGROUND_APP_MANIFEST_SHA256
  unset NODE_URL V5_ARCHIVE_NODE_URL OXIDE_MANIFEST_URL OXIDE_PORTAL PLYG_NODE_OVERRIDE PLYG_ARCHIVE_NODE_OVERRIDE
  unset PLYG_V6_NODE_URL PLYG_V5_ARCHIVE_NODE_URL
  load_target "$2"
  [ -n "${TARGET_DEPLOYMENT}" ] && [ "$(jq -er .generation "${TARGET_FILE}")" = v6 ] ||
    die "Wallet-only requires a v6 playground"
  check_aws_account
  require_clean_worktree
  local work profile pin
  work="$(mktemp -d)"
  trap 'rm -rf -- "${work}"' EXIT
  profile="${work}/${TARGET_PROFILE_PREFIX}-v6.json"
  playground_current "${profile}" || die "No active playground profile"
  pin="${work}/wallet-input.json"
  verify_active_playground_wallet "${profile}" "${pin}"
  export PLAYGROUND_WALLET_INPUT="${pin}" PLAYGROUND_ACTIVE_PROFILE="${profile}"
  local build_env=(env -i "HOME=${HOME}" "PATH=${PATH}"
    AWS_EC2_METADATA_DISABLED=true AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
    "PLAYGROUND_WALLET_INPUT=${pin}" "PLAYGROUND_ACTIVE_PROFILE=${profile}")
  local name
  for name in CI GITHUB_ACTIONS RUNNER_TEMP TMPDIR OBSIDION_BUILD_CACHE NOIR_STORE STRIP_CONTRACT_DEBUG \
    VITE_PASSKEY_ENVIRONMENT VITE_METRICS_ENVIRONMENT VITE_APP_VERSION VITE_ZK_MONEY_LINK_HOST \
    VITE_PREDICATE_VERIFICATION_HASH VITE_PREDICATE_CHAIN VITE_PREDICATE_DISABLED \
    VITE_REGISTRATION_ASK_DEPOSIT_TOTAL VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL \
    WEB_WALLET_PREDICATE_VERIFICATION_HASH WEB_WALLET_PREDICATE_DISABLED; do
    [[ ! -v "${name}" ]] || build_env+=("${name}=${!name}")
  done
  "${build_env[@]}" node packages/generation-v5/scripts/check.mjs
  "${build_env[@]}" OXIDE_REFUND_CIRCUITS=required \
    scripts/bootstrap-worktree.sh build:web-deps
  load_target "$2"
  "${build_env[@]}" OXIDE_MANIFEST_URL="${OXIDE_MANIFEST_URL}" OXIDE_PORTAL="${OXIDE_PORTAL}" \
    PLAYGROUND_APP_MANIFEST_SHA256="${PLAYGROUND_APP_MANIFEST_SHA256}" \
    PLAYGROUND_APP_ACCOUNT_FACTORY="${PLAYGROUND_APP_ACCOUNT_FACTORY}" "${DEPLOYCTL}/bash/contracts/check_manifest_factory.sh"
  "${build_env[@]}" BAKE_PROFILE_DIR="${work}" REQUESTED_TARGET="${TARGET}" \
    "${DEPLOYCTL}/bash/web/prepare_web.sh" --target "${TARGET}"
  playground_current "${work}/current.json" && cmp -s "${profile}" "${work}/current.json" ||
    die "Active profile changed while building the wallet; retry against the active profile"
  "${DEPLOYCTL}/bash/web/deploy_web.sh" --target "${TARGET}" --assets-only
)

case "${1:-}" in
  dispatch) shift; dispatch "$@" ;;
  prepare) shift; prepare "$@" ;;
  relayer-plan) shift; relayer_plan "$@" ;;
  wallet-only) shift; wallet_only "$@" ;;
  *) die "Available playground operations: prepare, relayer-plan, wallet-only. Activation is disabled." ;;
esac
