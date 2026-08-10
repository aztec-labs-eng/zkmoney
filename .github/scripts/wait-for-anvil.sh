#!/usr/bin/env bash
# Wait for anvil, then assert the P256 precompile answers at 0x100. Foundry versions
# past the pin start fine but ignore --odyssey, which would let the e2e skip its AA23
# path green instead of failing.
#
# Usage: wait-for-anvil.sh [max-seconds] [rpc-url]

set -euo pipefail

MAX_SECONDS="${1:-30}"
RPC_URL="${2:-http://127.0.0.1:8545}"

for _ in $(seq 1 "${MAX_SECONDS}"); do
  if cast chain-id --rpc-url "${RPC_URL}" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

cast chain-id --rpc-url "${RPC_URL}" \
  || { echo "::error::anvil did not become reachable at ${RPC_URL}"; exit 1; }

# Standard P256 verify vector — returns 1 iff the precompile is present.
PROBE=$(cast call 0x0000000000000000000000000000000000000100 \
  0x0b92600a3fc4f95111f4db01f5fff1d12fe27e40eb0d5ed003eca1746f890f9b881b0bf21e93b9d34dad9aa4258ebec86511cd417a77436689005006fef395db57e868579b1a3910ed9c8749f92948479afb2ff15c4904be4528ac00f3262a02946ae9bb523d43b8fbbe919389395edcacc95308085c450db20e3c0149a6b415a13929f9cf60c8b9f706c77cbca623dd430029547228f6315345f706c1b35709 \
  --rpc-url "${RPC_URL}" || true)

if [ "${PROBE}" != "0x0000000000000000000000000000000000000000000000000000000000000001" ]; then
  echo "::error::P256 precompile absent at 0x100 (got '${PROBE}') — anvil --odyssey not active"
  exit 1
fi
