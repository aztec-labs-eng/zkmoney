#!/usr/bin/env bash
# Fail when an environment-scoped value never reached the built bundle. Presence in the GH
# environment is not presence in dist/: the wallet reads its config at boot, so an inlining
# regression ships a tier pointed at nothing and only fails in a user's browser.
#
# Usage: assert_bundle_baked.sh <dist-dir>
# Values come from the environment: WEB_WALLET_NODE_URL and WEB_WALLET_L1_RPC_URL are required,
# WEB_WALLET_PREDICATE_VERIFICATION_HASH is checked only when set and screening is enabled.
# WEB_WALLET_PREDICATE_DISABLED=true is the supported non-mainnet kill switch.

set -euo pipefail

ASSETS="${1:?dist directory required}/assets"
if [[ "${REQUESTED_TARGET:-}" == playground/* ]]; then
  source "$(dirname "${BASH_SOURCE[0]}")/../../lib/target/load_target_env.sh" "${REQUESTED_TARGET}"
  source "$(dirname "${BASH_SOURCE[0]}")/../../lib/target/load_playground_env.sh" "${REQUESTED_TARGET}"
  WEB_WALLET_NODE_URL="${NODE_URL:?NODE_URL required}"
fi
[ -d "${ASSETS}" ] || { echo "::error::${ASSETS} does not exist — the bundle did not build"; exit 1; }

check() {
  grep -rqF -- "$1" "${ASSETS}" || { echo "::error::$2 missing from bundle"; exit 1; }
}

check "${WEB_WALLET_NODE_URL:?WEB_WALLET_NODE_URL not set}" "node URL"
check "${WEB_WALLET_L1_RPC_URL:?WEB_WALLET_L1_RPC_URL not set}" "L1 RPC URL"
if [[ "${REQUESTED_TARGET:-}" == playground/* ]]; then
  check "${V5_ARCHIVE_NODE_URL:?V5_ARCHIVE_NODE_URL required}" "v5 archive node URL"
fi
[ "${WEB_WALLET_PREDICATE_DISABLED:-}" = true ] ||
  [ -z "${WEB_WALLET_PREDICATE_VERIFICATION_HASH:-}" ] ||
  check "${WEB_WALLET_PREDICATE_VERIFICATION_HASH}" "Predicate verification hash"
