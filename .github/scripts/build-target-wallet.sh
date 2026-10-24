#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "${HERE}/target-env.sh" "${1:?target required}"
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  source "${HERE}/playground-env.sh" "${TARGET}"
  export VITE_ACCOUNT_SERVICE_TEST_MODE=true VITE_ADMISSION_GATE=false
  export VITE_NETWORK=testnet VITE_PASSKEY_ENVIRONMENT=playground VITE_METRICS_ENVIRONMENT=staging
  export VITE_CONFIG_EDITOR=true
  export VITE_PASSKEY_DEPLOYMENT="${TARGET_DEPLOYMENT}"
  export VITE_PASSKEY_RP_ID="$(jq -r .passkeyRpId "${TARGET_FILE}")"
  export VITE_CONFIG_PROFILE_URL="$(jq -r .configProfileUrl "${TARGET_FILE}")"
  if [ -n "${CONFIG_VERSION:-}" ]; then
    export VITE_BAKED_CONFIG_PROFILE_URL="${VITE_CONFIG_PROFILE_URL%/current.json}/${CONFIG_VERSION}.json"
  fi
  export VITE_CONFIG_EXPECTED_PROFILE_ID="$(jq -r .expectedProfileId "${TARGET_FILE}")"
  export VITE_ACCOUNT_SERVICE_URL="https://account.$(jq -r .domain "${TARGET_FILE}")"
  export VITE_WALLET_URL="$(jq -r .walletOrigin "${TARGET_FILE}")"
  export VITE_NODE_URL="${NODE_URL:?Set NODE_URL or PLYG_V6_NODE_URL for playground}"
  export VITE_V5_ARCHIVE_NODE_URL="${V5_ARCHIVE_NODE_URL:?Set V5_ARCHIVE_NODE_URL or PLYG_V5_ARCHIVE_NODE_URL for playground}"
  export VITE_ZKMONEY_API_URL=""
else
  [ "${VITE_ADMISSION_GATE:-}" = true ] || { echo "Canonical wallet deployments require admission" >&2; exit 1; }
fi
pnpm --filter @obsidion/web-wallet build
node scripts/passkeys/assert-target.mjs packages/web-wallet/dist "${VITE_PASSKEY_ENVIRONMENT}" --live
