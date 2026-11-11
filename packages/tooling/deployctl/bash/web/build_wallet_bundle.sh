#!/usr/bin/env bash
# Builds packages/web-wallet/dist for a target, then checks the passkey settings it baked.
#
# Usage: [BAKE_PROFILE_DIR=<dir>] [BAKE_COMMITTED_FEATURES=true] build_wallet_bundle.sh <target>
#   (from the repository root)

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${HERE}/../lib/web_common.sh"
load_wallet_target_env "${1:?target required}"
# A run that composed this release's profile bakes that file: the bytes it publishes.
if [ -n "${BAKE_PROFILE_DIR:-}" ]; then
  VITE_BAKED_CONFIG_PROFILE_FILE="$(cd "${BAKE_PROFILE_DIR}" && pwd)/${VITE_CONFIG_EXPECTED_PROFILE_ID}.json"
  export VITE_BAKED_CONFIG_PROFILE_FILE
fi
# A run that publishes the features document bakes the committed one, as it publishes it.
features_file="packages/backend/config-service/features/${VITE_CONFIG_EXPECTED_PROFILE_ID}.json"
if [ "${BAKE_COMMITTED_FEATURES:-}" = true ] && [ -f "${features_file}" ]; then
  VITE_BAKED_FEATURES_FILE="$(pwd)/${features_file}"
  export VITE_BAKED_FEATURES_FILE
fi
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  load_playground_env "${TARGET}"
  export VITE_ACCOUNT_SERVICE_TEST_MODE=true VITE_ADMISSION_GATE=false
  export VITE_PASSKEY_ENVIRONMENT=playground VITE_METRICS_ENVIRONMENT=staging
  export VITE_CONFIG_EDITOR=true
  export VITE_PASSKEY_DEPLOYMENT="${TARGET_DEPLOYMENT}"
  export VITE_PASSKEY_RP_ID="$(jq -r .passkeyRpId "${TARGET_FILE}")"
  export VITE_WALLET_URL="$(jq -r .walletOrigin "${TARGET_FILE}")"
  export VITE_NODE_URL="${NODE_URL:?Set NODE_URL or PLYG_V6_NODE_URL for playground}"
  export VITE_V5_ARCHIVE_NODE_URL="${V5_ARCHIVE_NODE_URL:?Set V5_ARCHIVE_NODE_URL or PLYG_V5_ARCHIVE_NODE_URL for playground}"
  export VITE_ZKMONEY_API_URL=""
else
  [ "${VITE_ADMISSION_GATE:-}" = true ] || { echo "Canonical wallet deployments require admission" >&2; exit 1; }
fi
pnpm --filter @obsidion/web-wallet build
node scripts/passkeys/assert-target.mjs packages/web-wallet/dist "${VITE_PASSKEY_ENVIRONMENT}" --live
