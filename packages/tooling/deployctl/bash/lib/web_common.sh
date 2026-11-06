#!/usr/bin/env bash
# The wallet build's tier settings. load_wallet_target_env loads the target and exports them.
#
# Usage: source bash/lib/web_common.sh

source "$(dirname "${BASH_SOURCE[0]}")/target_common.sh"

load_wallet_target_env() { # <target>
  load_target_env "$1" || return 1
  export VITE_NETWORK="$(jq -r .network "${TARGET_FILE}")"
  export VITE_CONFIG_PROFILE_URL="$(jq -r .configProfileUrl "${TARGET_FILE}")"
  export VITE_CONFIG_EXPECTED_PROFILE_ID="$(jq -r .expectedProfileId "${TARGET_FILE}")"
  export VITE_ACCOUNT_SERVICE_URL="$(jq -r .accountServiceUrl "${TARGET_FILE}")"
}
