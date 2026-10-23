#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "${HERE}/target-env.sh" "${1:?target required}"
if [ -n "${TARGET_INSTALLATION}" ]; then
  export VITE_ACCOUNT_SERVICE_TEST_MODE=false VITE_ADMISSION_GATE=true
  if [ "${INSTALLATION_REGISTRATION_MODE}" = test ]; then
    export VITE_ACCOUNT_SERVICE_TEST_MODE=true VITE_ADMISSION_GATE=false
  fi
  export VITE_NETWORK=testnet VITE_PASSKEY_ENVIRONMENT=dev VITE_METRICS_ENVIRONMENT=dev
  export VITE_PASSKEY_INSTALLATION="${TARGET_INSTALLATION}"
  export VITE_PASSKEY_RP_ID="$(jq -r .passkeyRpId "${TARGET_FILE}")"
  export VITE_CONFIG_PROFILE_URL="$(jq -r .configProfileUrl "${TARGET_FILE}")"
  export VITE_CONFIG_EXPECTED_PROFILE_ID="$(jq -r .expectedProfileId "${TARGET_FILE}")"
  export VITE_ACCOUNT_SERVICE_URL="https://account.$(jq -r .domain "${TARGET_FILE}")"
  export VITE_WALLET_URL="$(jq -r .walletOrigin "${TARGET_FILE}")"
  export VITE_NODE_URL="$(jq -r .nodeUrl "${TARGET_FILE}")"
  export VITE_ZKMONEY_API_URL=/svc/usage
else
  [ "${VITE_ADMISSION_GATE:-}" = true ] || { echo "Canonical wallet deployments require admission" >&2; exit 1; }
fi
pnpm --filter @obsidion/web-wallet build
node scripts/passkeys/assert-target.mjs packages/web-wallet/dist "${VITE_PASSKEY_ENVIRONMENT}" --live
if [ -n "${TARGET_INSTALLATION}" ]; then
  node packages/tooling/deployment-control/src/cli.ts bundle "${TARGET}" packages/web-wallet/dist
fi
