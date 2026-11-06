#!/usr/bin/env bash
# Composes the profile a contracts deploy of this commit would publish, from the same reads the
# deploy makes, sending and publishing nothing: the contract graph is planned, never sent. $PLAN_DIR
# names the output directory for a caller that checks a deploy against it.
#
# Usage: deployctl contracts prepare --target <target> [--slot <version>]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"

target="" slot=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
need pnpm
load_target "${target}"
check_aws_account
commit="$(git rev-parse HEAD)"

mkdir -p .deploy-state "${PLAN_DIR:-.deploy-state}"
run_dir="$(cd "${PLAN_DIR:-$(mktemp -d .deploy-state/plan.XXXXXX)}" && pwd)"
export MANIFEST_SLICE_PATH="${run_dir}/contracts.json" MANIFEST_DIR="${run_dir}/profiles"
export DEPLOY_SOURCE_COMMIT="${commit}"
[ -z "${TARGET_DEPLOYMENT}" ] || source "${DEPLOYCTL}/lib/target/load_playground_env.sh" "${TARGET}"

profile="${DEPLOYCTL}/lib/profile"
"${profile}/check_profile_publish_env.sh" "${TARGET}" infra contracts
PREVIOUS_GENERATION_PROFILE="$("${profile}/snapshot_current_profile.sh" "${TARGET}" |
  jq -r '.previousGenerationProfile // empty')"
export PREVIOUS_GENERATION_PROFILE
"${DEPLOYCTL}/contracts/lib/seed_contracts_envelope.sh" "${TARGET}"
"${DEPLOYCTL}/contracts/lib/run_contract_deployer.sh" "${TARGET}" --plan ${slot:+--slot "${slot}"}
"${profile}/compose_profile.sh" "${TARGET}" "${commit}" "${slot}"
echo "deployctl: planned profile in ${MANIFEST_DIR}"
