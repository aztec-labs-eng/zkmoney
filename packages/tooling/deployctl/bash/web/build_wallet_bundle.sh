#!/usr/bin/env bash
# Builds packages/web-wallet/dist for a target, then checks the passkey settings it baked. The
# build's source maps go to packages/web-wallet/dist-source-maps, with the release they belong to:
# dist is published whole, and the maps are for upload_wallet_source_maps.sh alone.
#
# Usage: [BAKE_PROFILE_DIR=<dir>] build_wallet_bundle.sh <target>   (from the repository root)

set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${HERE}/../lib/web_common.sh"
load_wallet_target_env "${1:?target required}"
# A run that composed this release's profile bakes that file: the bytes it publishes.
if [ -n "${BAKE_PROFILE_DIR:-}" ]; then
  VITE_BAKED_CONFIG_PROFILE_FILE="$(cd "${BAKE_PROFILE_DIR}" && pwd)/${VITE_CONFIG_EXPECTED_PROFILE_ID}.json"
  export VITE_BAKED_CONFIG_PROFILE_FILE
fi
if [ -n "${TARGET_DEPLOYMENT}" ]; then
  load_playground_env "${TARGET}"
  export VITE_ACCOUNT_SERVICE_TEST_MODE=true
  export VITE_PASSKEY_ENVIRONMENT=playground VITE_METRICS_ENVIRONMENT=staging
  export VITE_CONFIG_EDITOR=true
  export VITE_PASSKEY_DEPLOYMENT="${TARGET_DEPLOYMENT}"
  export VITE_PASSKEY_RP_ID="$(jq -r .passkeyRpId "${TARGET_FILE}")"
  export VITE_WALLET_URL="$(jq -r .walletOrigin "${TARGET_FILE}")"
  export VITE_NODE_URL="${NODE_URL:?Set NODE_URL or PLYG_V6_NODE_URL for playground}"
  export VITE_V5_ARCHIVE_NODE_URL="${V5_ARCHIVE_NODE_URL:?Set V5_ARCHIVE_NODE_URL or PLYG_V5_ARCHIVE_NODE_URL for playground}"
  export VITE_ZKMONEY_API_URL=""
  # Card services this deployment's wallet calls across origins (docs/named-deployments.md): a card
  # sandbox, or the real dev services with a provider simulator (PLYG_CARD_MODE=dev-services).
  if [ "${PLYG_CARD_ENABLED:-}" = true ]; then
    case "${PLYG_CARD_MODE:-sandbox}" in
      sandbox | dev-services) ;;
      *) echo "PLYG_CARD_MODE must be sandbox or dev-services, not ${PLYG_CARD_MODE}" >&2; exit 1 ;;
    esac
    export VITE_CARD_ENABLED=true VITE_CARD_MODE="${PLYG_CARD_MODE:-sandbox}"
    export VITE_CARD_API_URL="${PLYG_CARD_API_URL:?Set PLYG_CARD_API_URL with PLYG_CARD_ENABLED}"
    export VITE_CARD_CONTROL_URL="${PLYG_CARD_CONTROL_URL:-}"
    export VITE_CARD_REGISTRY="${PLYG_CARD_REGISTRY:-}"
    export VITE_CARD_SERVICE_ACCOUNT="${PLYG_CARD_SERVICE_ACCOUNT:-}"
  fi
fi
DIST="packages/web-wallet/dist"
SOURCE_MAPS="packages/web-wallet/dist-source-maps"
# hidden: the JavaScript names no map, so the published bytes are those of a build without maps.
pnpm --filter @obsidion/web-wallet build --sourcemap hidden
rm -rf "${SOURCE_MAPS}"
while IFS= read -r -d '' map; do
  mkdir -p "${SOURCE_MAPS}/$(dirname "${map#"${DIST}/"}")"
  mv "${map}" "${SOURCE_MAPS}/${map#"${DIST}/"}"
done < <(find "${DIST}" -name '*.map' -print0)
# The release this bundle's error reports carry (packages/web-wallet/src/lib/analytics.ts).
mkdir -p "${SOURCE_MAPS}"
printf '%s\n' "${VITE_APP_VERSION:-}" >"${SOURCE_MAPS}/release"
node scripts/passkeys/assert-target.mjs packages/web-wallet/dist "${VITE_PASSKEY_ENVIRONMENT}" --live
