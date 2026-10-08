#!/usr/bin/env bash
# A second local network on the anvil of a running `aztec start --local-network`: its own L1 deployment (registry,
# rollup) on the same chain, node on :8081. Two-rollup migration tests read the frozen source on :8080 and settle on
# this destination.
#
# `aztec` starts anvil only when `--local-network` is its first option, so `--port` comes first. The destination
# deploys, validates and publishes with anvil account #9; the source sequencer publishes with #0.
# Stop this node before the source: the source's process owns the shared anvil.
set -euo pipefail

export ARCHIVER_POLLING_INTERVAL_MS=500 P2P_BLOCK_CHECK_INTERVAL_MS=500 SEQ_TX_POLLING_INTERVAL_MS=500 \
  WS_BLOCK_CHECK_INTERVAL_MS=500 ARCHIVER_VIEM_POLLING_INTERVAL_MS=500
export TEST_ACCOUNTS=true L1_CHAIN_ID=31337 ETHEREUM_HOSTS="${L1_RPC_URL:-http://127.0.0.1:8545}"
export LOG_LEVEL="${LOG_LEVEL:-info;silent:sequencer;verbose:debug_log}"
DESTINATION_KEY=0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6
export VALIDATOR_PRIVATE_KEYS=$DESTINATION_KEY SEQ_PUBLISHER_PRIVATE_KEYS=$DESTINATION_KEY
exec aztec start --port "${DESTINATION_PORT:-8081}" --admin-port "${DESTINATION_ADMIN_PORT:-8881}" --local-network
