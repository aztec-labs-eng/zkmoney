#!/usr/bin/env bash
# Publishes the committed features document of <target> on $MANIFEST_AZTEC_VERSION, after checking
# it against the tier's profile, its pinned Oxide deployment and every chain it names. Run by
# go_live.sh as the last step of a deploy.
#
# Usage: publish_features.sh <target> [--profile <dir>] [--dry-run]
#   --profile   check against <dir>/<profileId>.json, the profile this run composed, not the live one

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
shift
profile_dir="" dry=()
while [ $# -gt 0 ]; do
  case "$1" in
    --profile) profile_dir="${2:?--profile needs a directory}"; shift 2 ;;
    --dry-run) dry=(--dry-run); shift ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done
read_store_facts

features="$(pwd)/packages/backend/config-service/features/${PROFILE_ID}.json"
if [ ! -f "${features}" ]; then
  echo "::notice::no committed features document for ${PROFILE_ID} — nothing to publish"
  exit 0
fi
if [ "${CS_BUCKET}" = NONE ]; then
  echo "::warning::config-service infra disabled for ${TARGET} — nothing to publish"
  exit 0
fi
if [ -n "${profile_dir}" ]; then
  profile=(--profile "$(cd "${profile_dir}" && pwd)/${PROFILE_ID}.json")
else
  profile=(--profile-url "$(jq -er .configProfileUrl "${TARGET_FILE}")")
fi
distribution=()
[ "${CS_DISTRIBUTION}" = NONE ] || distribution=(--distribution "${CS_DISTRIBUTION}")

pnpm --dir packages/backend/config-service publish:features -- --features "${features}" \
  --generation "${GENERATION}" --bucket "${CS_BUCKET}" "${profile[@]}" \
  ${distribution[@]+"${distribution[@]}"} ${dry[@]+"${dry[@]}"}
