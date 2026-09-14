#!/usr/bin/env bash
# Preflight for a web-wallet preview build: every baked value present, the passkey environment selected per
# target (RP IDs live in @obsidion/core) with the host zone and the paired campaign zone under its RP, and a
# prod-backed preview mainnet with the admission gate on.
# Usage: web-wallet-preview-config.sh <staging|prod-preview>  (reads WEB_WALLET_PREVIEW_*, writes $GITHUB_OUTPUT)

set -euo pipefail

TARGET="${1:?target required (staging|prod-preview)}"

missing=""
for name in NETWORK NODE_URL NODE_API_KEY CONFIG_PROFILE_URL CONFIG_EXPECTED_PROFILE_ID \
            ACCOUNT_SERVICE_URL L1_RPC_URL HOST_ZONE PREDICATE_VERIFICATION_HASH PREDICATE_CHAIN; do
  var="WEB_WALLET_PREVIEW_${name}"
  case "${!var:-}" in ""|REPLACE_ME_*) missing="${missing} ${var}" ;; esac
done
case "${WEB_WALLET_GOOGLE_CLIENT_ID:-}" in ""|REPLACE_ME_*) missing="${missing} WEB_WALLET_GOOGLE_CLIENT_ID" ;; esac
[ -z "${missing}" ] || {
  echo "::error::preview environment variables unset or placeholders:${missing}"
  exit 1
}

# Staging previews share staging's RP; prod-backed ones get their own, never prod's. The RP IDs here
# mirror WEB_PASSKEY_RP_IDS so the host zone can be checked before anything builds.
case "${TARGET}" in
  staging) PASSKEY_ENVIRONMENT="preview"; RP_ID="staging.zk.money" ;;
  prod-preview) PASSKEY_ENVIRONMENT="prod-preview"; RP_ID="preview.zk.money" ;;
  *) echo "::error::unknown target ${TARGET}"; exit 1 ;;
esac
ZONE="${WEB_WALLET_PREVIEW_HOST_ZONE}"
[ "${ZONE}" = "${RP_ID}" ] || [[ "${ZONE}" == *".${RP_ID}" ]] || {
  echo "::error::preview host zone ${ZONE} is neither the passkey RP ${RP_ID} nor a subdomain of it"
  exit 1
}

# The paired campaign preview's zone; required for prod-backed previews, which always pair.
CAMPAIGN_ZONE="${LAUNCH_CAMPAIGN_PREVIEW_HOST_ZONE:-}"
case "${CAMPAIGN_ZONE}" in REPLACE_ME_*) CAMPAIGN_ZONE="" ;; esac
if [ -n "${CAMPAIGN_ZONE}" ]; then
  [ "${CAMPAIGN_ZONE}" = "${RP_ID}" ] || [[ "${CAMPAIGN_ZONE}" == *".${RP_ID}" ]] || {
    echo "::error::campaign preview zone ${CAMPAIGN_ZONE} is not under the passkey RP ${RP_ID} — the hand-off passkey would not work there"
    exit 1
  }
fi

if [ "${TARGET}" = prod-preview ]; then
  [ "${WEB_WALLET_PREVIEW_NETWORK}" = mainnet ] || {
    echo "::error::prod-backed previews build for mainnet, not ${WEB_WALLET_PREVIEW_NETWORK}"
    exit 1
  }
  [ "${WEB_WALLET_PREVIEW_ADMISSION_GATE:-}" = true ] || {
    echo "::error::WEB_WALLET_PREVIEW_ADMISSION_GATE must be true for prod-backed previews (same gate as the canonical prod wallet)"
    exit 1
  }
  [ -n "${CAMPAIGN_ZONE}" ] || {
    echo "::error::LAUNCH_CAMPAIGN_PREVIEW_HOST_ZONE is unset — a prod-backed preview always pairs with its campaign preview, which answers the admission gate"
    exit 1
  }
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "passkey_environment=${PASSKEY_ENVIRONMENT}"
    echo "campaign_zone=${CAMPAIGN_ZONE}"
    echo "admission_gate=${WEB_WALLET_PREVIEW_ADMISSION_GATE:-false}"
  } >> "${GITHUB_OUTPUT}"
fi
echo "preview config ok: target=${TARGET} zone=${ZONE} passkey_env=${PASSKEY_ENVIRONMENT} rp=${RP_ID} campaign_zone=${CAMPAIGN_ZONE:-none}"
