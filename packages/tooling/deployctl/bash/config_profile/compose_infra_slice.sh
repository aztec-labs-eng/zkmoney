#!/usr/bin/env bash
# Composes the infra slice into the local profile version for <full-sha>: the service, paylink and
# public L1 RPC URLs and the optional `bridge` block from the resolved target, and $NODE_URL (SSM
# common/AZTEC_NODE_URL fallback).
#
# Usage: compose_infra_slice.sh <target> <full-sha>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/config_profile_common.sh"
load_config_profile "${1:?target required}"
SHA="${2:?full commit sha required}"
read_store_facts
open_config_profile_version

node_url="${NODE_URL:-}"
if [ -z "${node_url}" ]; then
  node_url="$(aws ssm get-parameter --with-decryption \
    --name "${SSM_PREFIX}/common/AZTEC_NODE_URL" --query Parameter.Value --output text)" ||
    { echo "\$NODE_URL unset and ${SSM_PREFIX}/common/AZTEC_NODE_URL unavailable — cannot publish" >&2; exit 1; }
fi
# The profile is served from a public CDN path, so the L1 endpoint it advertises is the tier's
# PUBLIC one from targets/<tier>.json — common/L1_RPC_URL is paid and carries its key in the URL.
l1_rpc_url="$(jq -r '.l1RpcUrl // empty' "${TARGET_FILE}")"
[ -n "${l1_rpc_url}" ] ||
  { echo "no l1RpcUrl in ${TARGET_FILE} — the published endpoint must be a public one" >&2; exit 1; }
doc="$(echo "${doc}" | jq --arg ver "${ver}" \
  --arg node "${node_url}" --arg l1rpc "${l1_rpc_url}" \
  --arg account "$(jq -r .accountServiceUrl "${TARGET_FILE}")" \
  --arg zkmoney "$(jq -r '.zkmoneyApiUrl // "NONE"' "${TARGET_FILE}")" \
  --arg paylink "$(jq -r .paylinkDomain "${TARGET_FILE}")" \
  --argjson bridge "$(jq -c .bridge "${TARGET_FILE}")" '
  .versions[$ver] += {nodeUrl: $node, l1RpcUrl: $l1rpc,
                      accountServiceUrl: $account, paylinkDomain: $paylink, bridge: $bridge}
  | del(.versions[$ver].bridge | nulls)
  | if $zkmoney == "NONE" then del(.versions[$ver].zkmoneyApiUrl)
    else .versions[$ver].zkmoneyApiUrl = $zkmoney end')"
save_config_profile_version
