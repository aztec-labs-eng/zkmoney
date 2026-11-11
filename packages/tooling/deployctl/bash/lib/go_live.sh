#!/usr/bin/env bash
# Takes a `deployctl deploy` live once every one of its tracks has succeeded, in order: composes the
# config profile and checks it against the plan, publishes it, rolls the backend pinned to it,
# publishes the wallet, promotes the config profile, and publishes the features document checked
# against the profile now live. Run by deploy_all.sh, not by deployctl.
#
# Usage: go_live.sh --target <target> [--config-profile <plan-dir> [--slot <version>]
#          [--promote <expected-current-etag>]] [--backend [--services <csv>]] [--web]
#          [--features [--dry-run]]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/deploy_common.sh"

target="" plan_dir="" slot="" current_etag="" promote=false backend=false services="" web=false
features=false features_dry=()
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --config-profile) plan_dir="${2:?--config-profile needs a value}"; shift 2 ;;
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --promote) promote=true; current_etag="${2:?--promote needs the expected current ETag}"; shift 2 ;;
    --backend) backend=true; shift ;;
    --services) services="${2:?--services needs a value}"; shift 2 ;;
    --web) web=true; shift ;;
    --features) features=true; shift ;;
    --dry-run) features_dry=(--dry-run); shift ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
load_target "${target}"
commit="$(git rev-parse HEAD)"
config_profile="${DEPLOYCTL}/bash/config_profile"
services_flag=()
[ -z "${services}" ] || services_flag=(--services "${services}")

if [ -n "${plan_dir}" ]; then
  "${config_profile}/compose_config_profile.sh" "${TARGET}" "${commit}" "${slot}"
  phase "check — the deployed profile against the plan (${TARGET})"
  "${config_profile}/check_config_profile_against_plan.sh" "${TARGET}" "${plan_dir}/profiles" "${MANIFEST_DIR}"
  # The planned bytes ship, so a wallet baked from the plan carries exactly the published profile.
  cp "${plan_dir}"/profiles/*.json "${MANIFEST_DIR}/"
fi

if [ "${backend}" = true ]; then
  phase "backend — images (${TARGET})"
  # Reuses the images built early; builds any this run's apply added, or all of a new tier's.
  "${DEPLOYCTL}/bash/backend/prepare_backend.sh" --target "${TARGET}" ${services_flag[@]+"${services_flag[@]}"}
fi

roll_env=()
if [ -n "${plan_dir}" ]; then
  phase "publish — config-service version (${TARGET})"
  "${DEPLOYCTL}/bash/config_profile/publish_class_release.sh" "${TARGET}" "${commit}"
  publish_output="$(mktemp)"
  trap 'rm -f "${publish_output}"' EXIT
  GITHUB_OUTPUT="${publish_output}" "${config_profile}/publish_config_profile.sh" "${TARGET}" "${commit}"
  version="$(sed -n 's/^version=//p' "${publish_output}")"
  [ -n "${version}" ] || die "profile publisher returned no version"
  roll_env=(CONFIG_VERSION="${version}")
fi

if [ "${backend}" = true ]; then
  phase "backend — roll (${TARGET})"
  # The images were prepared above; deploy_backend.sh would prepare them again.
  env ${roll_env[@]+"${roll_env[@]}"} "${DEPLOYCTL}/bash/backend/roll_services.sh" "${TARGET}" "${commit}" \
    "${services}"
fi

# The web wallet ships only when the operator asks (no merge- or PR-triggered publishes).
if [ "${web}" = true ]; then
  phase "web wallet — publish (${TARGET})"
  "${DEPLOYCTL}/bash/web/deploy_web.sh" --target "${TARGET}"
fi

# The roll ran on the version published above; promotion only copies those stored bytes to current.
if [ "${promote}" = true ]; then
  phase "promote — config-service current (${TARGET})"
  EXPECTED_CURRENT_ETAG="${current_etag}" "${config_profile}/promote_config_profile.sh" "${TARGET}" "${commit}"
fi

# After the promote, so its Oxide roles resolve in the deployment this run pinned. That profile is
# the file the run composed: the CDN may still serve the old one.
if [ "${features}" = true ]; then
  phase "features — publish (${TARGET})"
  profile_file=()
  [ "${promote}" = false ] || profile_file=(--profile "${MANIFEST_DIR}")
  "${config_profile}/publish_features.sh" "${TARGET}" ${profile_file[@]+"${profile_file[@]}"} \
    ${features_dry[@]+"${features_dry[@]}"}
fi
