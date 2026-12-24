#!/usr/bin/env bash
# A second local network on the anvil of a running `aztec start --local-network`: its own L1 deployment (registry,
# rollup) on the same chain, node on :8081. Two-rollup migration tests read the frozen source on :8080 and settle on
# this destination.
#
# `aztec` starts anvil only when `--local-network` is its first option, so `--port` comes first. The destination
# deploys, validates and publishes with anvil account #8: the source sequencer publishes with #0, and the migration
# e2e's relayer signs with #9.
# Stop this node before the source: the source's process owns the shared anvil.
set -euo pipefail

export ARCHIVER_POLLING_INTERVAL_MS=500 P2P_BLOCK_CHECK_INTERVAL_MS=500 SEQ_TX_POLLING_INTERVAL_MS=500 \
  WS_BLOCK_CHECK_INTERVAL_MS=500 ARCHIVER_VIEM_POLLING_INTERVAL_MS=500
export TEST_ACCOUNTS=true L1_CHAIN_ID=31337 ETHEREUM_HOSTS="${L1_RPC_URL:-http://127.0.0.1:8545}"
export LOG_LEVEL="${LOG_LEVEL:-info;silent:sequencer;verbose:debug_log}"
DESTINATION_KEY=0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97
export VALIDATOR_PRIVATE_KEYS=$DESTINATION_KEY SEQ_PUBLISHER_PRIVATE_KEYS=$DESTINATION_KEY
# As sandbox-up.sh sets it, so that this sequencer's tips do not compound either.
export L1_PRIORITY_FEE_BUMP_PERCENTAGE="${L1_PRIORITY_FEE_BUMP_PERCENTAGE:-0}"
aztec start --port "${DESTINATION_PORT:-8081}" --admin-port "${DESTINATION_ADMIN_PORT:-8881}" --local-network &
node=$!

# This deploy sets anvil's block timestamp interval again (../README.md); drop it once the node answers.
until curl -sf -X POST "http://localhost:${DESTINATION_PORT:-8081}" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"node_getVersion","params":[],"id":1}' | grep -q '"result"'; do
  kill -0 "$node" 2>/dev/null || { echo "destination node exited before answering" >&2; exit 1; }
  sleep 1
done
curl -sf -m 5 -X POST "$ETHEREUM_HOSTS" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","method":"anvil_removeBlockTimestampInterval","params":[],"id":1}' | grep -q '"result"' \
  || { echo "could not remove anvil's block timestamp interval on $ETHEREUM_HOSTS" >&2; kill "$node"; exit 1; }
wait "$node"
