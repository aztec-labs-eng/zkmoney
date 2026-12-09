#!/usr/bin/env bash
# Takes a `deployctl deploy` live once every one of its tracks has succeeded, in order: composes the
# config profile and checks it against the plan, publishes it, rolls the backend pinned to it,
# publishes the wallet, and promotes the config profile. Run by deploy_all.sh, not by deployctl.
#
# Usage: go_live.sh --target <target> [--config-profile <plan-dir> [--slot <version>]
#          [--promote <expected-current-etag>]] [--backend [--services <csv>]] [--web]

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/deploy_common.sh"
source "${DEPLOYCTL}/bash/lib/log_common.sh"

target="" plan_dir="" slot="" current_etag="" promote=false backend=false services="" web=false
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target="${2:?--target needs a value}"; shift 2 ;;
    --config-profile) plan_dir="${2:?--config-profile needs a value}"; shift 2 ;;
    --slot) slot="${2:?--slot needs a value}"; shift 2 ;;
    --promote) promote=true; current_etag="${2:?--promote needs the expected current ETag}"; shift 2 ;;
    --backend) backend=true; shift ;;
    --services) services="${2:?--services needs a value}"; shift 2 ;;
    --web) web=true; shift ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "${target}" ] || die "--target is required"
if [[ "${target}" == playground/* ]]; then
  source "${DEPLOYCTL}/bash/lib/playground_release.sh"
  require_legacy_go_live "${target}"
fi
load_target "${target}"
[ -z "${TARGET_DEPLOYMENT}" ] || require_legacy_playground
commit="$(git rev-parse HEAD)"
config_profile="${DEPLOYCTL}/bash/config_profile"
services_flag=()
[ -z "${services}" ] || services_flag=(--services "${services}")

if [ -n "${plan_dir}" ]; then
  run_logged compose-profile "${config_profile}/compose_config_profile.sh" "${TARGET}" "${commit}" "${slot}"
  run_logged check-profile "${config_profile}/check_config_profile_against_plan.sh" "${TARGET}" "${plan_dir}/profiles" "${MANIFEST_DIR}"
  # The planned bytes ship, so a wallet baked from the plan carries exactly the published profile.
  cp "${plan_dir}"/profiles/*.json "${MANIFEST_DIR}/"
fi

if [ "${backend}" = true ]; then
  # Reuses the images built early; builds any this run's apply added, or all of a new tier's.
  run_logged prepare-backend "${DEPLOYCTL}/bash/backend/prepare_backend.sh" --target "${TARGET}" ${services_flag[@]+"${services_flag[@]}"}
fi

roll_env=()
if [ -n "${plan_dir}" ]; then
  run_logged publish-class-release "${config_profile}/publish_class_release.sh" "${TARGET}" "${commit}"
  publish_output="$(mktemp)"
  trap 'rm -f "${publish_output}"' EXIT
  GITHUB_OUTPUT="${publish_output}" run_logged publish-profile "${config_profile}/publish_config_profile.sh" "${TARGET}" "${commit}"
  version="$(sed -n 's/^version=//p' "${publish_output}")"
  [ -n "${version}" ] || die "profile publisher returned no version"
  roll_env=(CONFIG_VERSION="${version}")
fi

if [ "${backend}" = true ]; then
  # The images were prepared above; deploy_backend.sh would prepare them again.
  run_logged roll-backend env ${roll_env[@]+"${roll_env[@]}"} "${DEPLOYCTL}/bash/backend/roll_services.sh" "${TARGET}" "${commit}" \
    "${services}"
fi

# The web wallet ships only when the operator asks (no merge- or PR-triggered publishes).
if [ "${web}" = true ]; then
  run_logged publish-wallet "${DEPLOYCTL}/bash/web/deploy_web.sh" --target "${TARGET}"
fi

# The roll ran on the version published above; promotion only copies those stored bytes to current.
if [ "${promote}" = true ]; then
  EXPECTED_CURRENT_ETAG="${current_etag}" run_logged promote-profile "${config_profile}/promote_config_profile.sh" "${TARGET}" "${commit}"
fi
