#!/usr/bin/env bash
# Deploys the selected layers of a target under one AWS identity and one source commit. Image builds
# start at once; then prepare, the gates, and the infra apply beside the plan, the contracts deploy
# and the wallet build. Nothing goes live until every track has succeeded; go_live.sh does the rest.
# Only a run with both infra and contracts plans, publishes and promotes a profile. Every run
# publishes the tier's committed features document last, unless it skips features.
#
# Usage: deployctl deploy --target <target> [--skip-infra] [--skip-contracts] [--skip-backend]
#          [--skip-features] [--web] [--services <csv>] [--slot <version>] [--dry-run] [--promote]
#          [--bootstrap-generation [--no-previous-generation]]
#   --web                     also build the wallet, baking the planned profile, and publish it
#   --promote                 point `current` at the published version once the roll succeeds
#   --bootstrap-generation    start a generation with nothing published (new tier, version bump)
#   --no-previous-generation  with --bootstrap-generation, on a fresh tier
#   --dry-run                 plan infra, dry-run contracts, skip the backend and the wallet
# Needs bash 5.1 or later (macOS: brew install bash).

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/deploy_common.sh"
source "${DEPLOYCTL}/bash/lib/run_tracks.sh"

target="" services="" slot="" dry_run=false promote=false web=false
skip_infra=false skip_contracts=false skip_backend=false skip_features=false
bootstrap_generation=false no_previous_generation=false
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --services) services="${2:?--services needs a value}"; shift 2 ;;
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    --promote) promote=true; shift ;;
    --web) web=true; shift ;;
    --skip-infra) skip_infra=true; shift ;;
    --skip-contracts) skip_contracts=true; shift ;;
    --skip-backend) skip_backend=true; shift ;;
    --skip-features) skip_features=true; shift ;;
    --bootstrap-generation) bootstrap_generation=true; shift ;;
    --no-previous-generation) no_previous_generation=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
[ "${skip_infra}${skip_contracts}${skip_backend}${skip_features}${web}" != truetruetruetruefalse ] ||
  die "every layer skipped — nothing to deploy"
[ "${skip_backend}" = false ] || [ -z "${services}" ] || die "--services with --skip-backend"
[ "${skip_contracts}" = false ] || [ -z "${slot}" ] || die "--slot with --skip-contracts"
[ "${promote}" = false ] || [ "${skip_infra}${skip_contracts}" = falsefalse ] ||
  die "--promote needs both infra and contracts — only that run publishes a profile"
[ "${bootstrap_generation}" = false ] || [ "${skip_infra}${skip_contracts}" = falsefalse ] ||
  die "--bootstrap-generation needs both profile slices — the first manifest is pinned into the version they compose"
[ "${no_previous_generation}" = false ] || [ "${bootstrap_generation}" = true ] ||
  die "--no-previous-generation requires --bootstrap-generation"
export BOOTSTRAP_GENERATION="${bootstrap_generation}" NO_PREVIOUS_GENERATION="${no_previous_generation}"

do_infra=true do_contracts=true do_backend=true do_web="${web}" do_features=true dry_flag=()
[ "${skip_features}" = false ] || do_features=false
[ "${skip_infra}" = false ] || do_infra=false
[ "${skip_contracts}" = false ] || do_contracts=false
[ "${skip_backend}${dry_run}" = falsefalse ] || do_backend=false
[ "${dry_run}" = false ] || do_web=false
[ "${dry_run}" = false ] || dry_flag=(--dry-run)
# A run that writes a profile slice; only one with both slices composes, checks and publishes one.
writes_slice=false full_config_profile=false
[ "${dry_run}" = true ] || [ "${do_infra}${do_contracts}" = falsefalse ] || writes_slice=true
[ "${writes_slice}${do_infra}${do_contracts}" != truetruetrue ] || full_config_profile=true

[ "${do_infra}" = false ] || need terraform
[ "${do_backend}" = false ] || need docker
load_target "${target}"
# The wallet names its profile by the source generation; the publish names it by this one.
source_generation="$(jq -r .generation "${TARGET_FILE}")"
[ -z "${MANIFEST_AZTEC_VERSION:-}" ] || [ "${MANIFEST_AZTEC_VERSION}" = "${source_generation}" ] ||
  die "MANIFEST_AZTEC_VERSION ${MANIFEST_AZTEC_VERSION} differs from the source generation ${source_generation}"
check_aws_account
[ "${dry_run}" = false ] || echo "deployctl: dry run — terraform plans, contracts dry-runs, no backend"
[ "${dry_run}" = true ] || require_clean_worktree
commit="$(git rev-parse HEAD)"
echo "deployctl: deploy of ${TARGET} at ${commit}"
run_dir="" image_context=""
cleanup() {
  stop_tracks stoppable
  [ -z "${run_dir}" ] || rm -rf "${run_dir}"
  [ -z "${image_context}" ] || rm -rf "${image_context}"
}
trap cleanup EXIT
trap 'stop_tracks all; exit 130' INT TERM

# The slices, the contracts envelope and the plan go to a directory of this run's own, so an earlier
# or concurrent run's files cannot be picked up.
if [ "${writes_slice}" = true ]; then
  network="$(jq -r .network "${TARGET_FILE}")"
  mkdir -p ".deploy-state/${network}"
  run_dir="$(mktemp -d "${REPO_ROOT}/.deploy-state/${network}/manifest.XXXXXX")"
  plan_dir="${run_dir}/plan"
  export MANIFEST_SLICE_PATH="${run_dir}/contracts.json"
  export MANIFEST_DIR="${MANIFEST_DIR:-${run_dir}/profiles}"
  export DEPLOY_SOURCE_COMMIT="${commit}"
fi

# A missing image registry fact stands in for "never applied": the same first apply publishes the
# deploy-state bucket the contracts deploy needs.
new_tier=false
[ "${dry_run}" = true ] ||
  [ "$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" -o "${TARGET}" backend/ecr-url)" != NONE ] || new_tier=true

# Images need only the source, frozen before prepare rewrites any of it. A new tier has no registry
# yet, so its images build after the join.
if [ "${do_backend}" = true ]; then
  image_context="$("${DEPLOYCTL}/bash/backend/freeze_image_context.sh")"
  export IMAGE_CONTEXT="${image_context}"
  [ "${new_tier}" = true ] || track images "${DEPLOYCTL}/bash/backend/build_service_images.sh" \
    "${TARGET}" "${commit}" "${image_context}" "${services}"
fi

# Builds what the selected layers run: the profile publisher's validator, the contract deployer,
# the wallet's dependencies and v5 source generation.
prepare=() wallet_env=()
if [ "${do_web}" = true ]; then
  prepare=(build:web-deps)
  wallet_env=(OXIDE_REFUND_CIRCUITS=required REQUIRE_SOURCE_GENERATIONS=true)
else
  [ "${writes_slice}${do_features}" = falsefalse ] || prepare+=(build:config-client)
  [ "${do_contracts}" = false ] || prepare+=(build:sdk)
fi
if [ ${#prepare[@]} -gt 0 ]; then
  need pnpm
  phase "prepare — ${prepare[*]}"
  # Install scripts never hold the deploy role.
  env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN ${wallet_env[@]+"${wallet_env[@]}"} \
    scripts/bootstrap-worktree.sh "${prepare[@]}"
fi
check_tracks

if [ -n "${TARGET_DEPLOYMENT}" ] && [ "${dry_run}" = false ]; then
  iac/scripts/seed-secrets.sh "${TARGET}"
  load_playground_env "${TARGET}"
fi

# Every remaining gate before the infra apply; a failure here costs nothing.
phase "gates — publish env, deploy params, /obsidion/${TARGET}/*"
config_profile="${DEPLOYCTL}/bash/config_profile"
expected_current_etag=""
if [ "${full_config_profile}" = true ]; then
  "${config_profile}/check_config_profile_env.sh" "${TARGET}" infra contracts
  phase "snapshot — config-service current (${TARGET})"
  snapshot="$("${config_profile}/snapshot_config_profile.sh" "${TARGET}")"
  expected_current_etag="$(jq -er .currentEtag <<< "${snapshot}")"
  PREVIOUS_GENERATION_PROFILE="$(jq -r '.previousGenerationProfile // empty' <<< "${snapshot}")"
  export PREVIOUS_GENERATION_PROFILE
  "${DEPLOYCTL}/bash/config_profile/check_class_release_base.sh" "${TARGET}"
fi
[ "${do_contracts}" = false ] || [ "${dry_run}" = true ] ||
  "${DEPLOYCTL}/bash/contracts/seed_contracts_envelope.sh" "${TARGET}"
[ "${skip_contracts}${skip_backend}" = truetrue ] || TIER="${TARGET_ENVIRONMENT}" iac/scripts/validate-secrets.sh
# The live checks run at the publish; a document that fails its own schema stops the run here.
[ "${do_features}" = false ] || pnpm --dir packages/backend/config-service -s validate:features
[ "${do_contracts}" = false ] || [ "$(jq -r .network "${TARGET_FILE}")" = sandbox ] ||
  "${DEPLOYCTL}/bash/contracts/check_manifest_factory.sh"
check_tracks

# iac/zkmoney-app publishes the facts bus the other layers resolve names from. An applied tier
# already has them, so only a new tier waits for the apply.
[ "${do_infra}" = false ] ||
  track terraform "${DEPLOYCTL}/bash/infra/deploy_infra.sh" --target "${TARGET}" ${dry_flag[@]+"${dry_flag[@]}"}
[ "${new_tier}" = false ] || join_tracks

# The contract deploy's SSM material, before it sends anything.
if [ "${do_contracts}" = true ] && { [ -z "${TARGET_DEPLOYMENT}" ] || [ "${do_infra}" = false ]; }; then
  "${DEPLOYCTL}/bash/contracts/run_contract_deployer.sh" "${TARGET}" --preflight \
    ${slot:+--slot "${slot}"} ${dry_flag[@]+"${dry_flag[@]}"}
fi
if [ "${full_config_profile}" = true ]; then
  phase "plan — the profile this deploy must compose (${TARGET})"
  PLAN_DIR="${plan_dir}" "${DEPLOYCTL}/bash/lib/plan_config_profile.sh" --target "${TARGET}" ${slot:+--slot "${slot}"}
fi
check_tracks

# Contracts before the roll, so a freshly rolled service never reads an unwritten slot.
if [ "${do_contracts}" = true ]; then
  track --must-finish contracts "${DEPLOYCTL}/bash/contracts/deploy_contracts.sh" --target "${TARGET}" \
    ${slot:+--slot "${slot}"} ${dry_flag[@]+"${dry_flag[@]}"}
fi
bake=()
[ "${full_config_profile}" = false ] || bake=(BAKE_PROFILE_DIR="${plan_dir}/profiles")
# The wallet bakes the features document this run publishes.
[ "${do_features}" = false ] || bake+=(BAKE_COMMITTED_FEATURES=true)
[ "${do_web}" = false ] ||
  track wallet env ${bake[@]+"${bake[@]}"} "${DEPLOYCTL}/bash/web/prepare_web.sh" --target "${TARGET}"

phase "join — waiting for every track"
join_tracks

go_live=(--target "${TARGET}")
if [ "${full_config_profile}" = true ]; then
  go_live+=(--config-profile "${plan_dir}")
  [ -z "${slot}" ] || go_live+=(--slot "${slot}")
  [ "${promote}" = false ] || go_live+=(--promote "${expected_current_etag}")
elif [ "${writes_slice}" = true ]; then
  phase "profile — not published (needs infra and contracts)"
fi
[ "${do_backend}" = false ] || go_live+=(--backend ${services:+--services "${services}"})
[ "${do_web}" = true ] || [ "${web}" = false ] || phase "web wallet — skipped (dry run)"
[ "${do_web}" = false ] || go_live+=(--web)
[ "${do_features}" = false ] || go_live+=(--features ${dry_flag[@]+"${dry_flag[@]}"})
"${DEPLOYCTL}/bash/lib/go_live.sh" "${go_live[@]}"

phase "done — ${TARGET} at ${commit:0:8}"
