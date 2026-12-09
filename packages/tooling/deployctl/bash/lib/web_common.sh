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
}

load_playground_web_endpoints() {
  if [ -z "${PLAYGROUND_ACTIVE_PROFILE:-}" ]; then
    load_playground_env "${TARGET}"
    return
  fi
  NODE_URL="$(jq -er '.versions[.current].nodeUrl | strings | select(startswith("https://"))' "${PLAYGROUND_ACTIVE_PROFILE}")"
  VITE_L1_RPC_URL="$(jq -er '.versions[.current].l1RpcUrl | strings | select(startswith("https://"))' "${PLAYGROUND_ACTIVE_PROFILE}")"
  export NODE_URL VITE_L1_RPC_URL
  export VITE_NODE_URL="${NODE_URL}" WEB_WALLET_NODE_URL="${NODE_URL}" WEB_WALLET_L1_RPC_URL="${VITE_L1_RPC_URL}"
  export VITE_NODE_API_KEY="" VITE_V5_ARCHIVE_NODE_URL="" VITE_V5_ARCHIVE_NODE_API_KEY="" V5_ARCHIVE_NODE_URL=""
}
