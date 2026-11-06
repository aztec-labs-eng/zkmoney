#!/usr/bin/env bash
# Exports the wallet build's tier settings from the resolved target into the sourcing shell.
#
# Usage: source load_wallet_target_env.sh <target>

source "$(dirname "${BASH_SOURCE[0]}")/../../lib/target/load_target_env.sh" "${1:?target required}" || return 1
export VITE_NETWORK="$(jq -r .network "${TARGET_FILE}")"
export VITE_CONFIG_PROFILE_URL="$(jq -r .configProfileUrl "${TARGET_FILE}")"
export VITE_CONFIG_EXPECTED_PROFILE_ID="$(jq -r .expectedProfileId "${TARGET_FILE}")"
export VITE_ACCOUNT_SERVICE_URL="$(jq -r .accountServiceUrl "${TARGET_FILE}")"
