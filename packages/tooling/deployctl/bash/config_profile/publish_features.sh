#!/usr/bin/env bash
# Publishes <target>'s committed features document,
# packages/backend/config-service/features/<profileId>.json, to its config store at
# features/<generation>/current.json, after checking it against the tier's live profile, its pinned
# Oxide deployment and every chain it names. Run with the tier's AWS credentials.
#
# Usage: MANIFEST_AZTEC_VERSION=<generation> publish_features.sh <target> [--dry-run]

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
shift
read_store_facts

features="$(pwd)/packages/backend/config-service/features/${PROFILE_ID}.json"
[ -f "${features}" ] || { echo "no features document for ${PROFILE_ID} at ${features}" >&2; exit 1; }
[ "${CS_BUCKET}" != NONE ] || { echo "${TARGET} has no config store" >&2; exit 1; }
distribution=()
[ "${CS_DISTRIBUTION}" = NONE ] || distribution=(--distribution "${CS_DISTRIBUTION}")

pnpm --dir packages/backend/config-service publish:features -- --features "${features}" \
  --generation "${GENERATION}" --bucket "${CS_BUCKET}" \
  --profile-url "$(jq -er .configProfileUrl "${TARGET_FILE}")" \
  ${distribution[@]+"${distribution[@]}"} "$@"
