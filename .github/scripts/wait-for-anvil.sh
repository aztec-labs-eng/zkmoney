#!/usr/bin/env bash
# wait-for-anvil.sh — Wait for Anvil to be reachable, then assert the P256
# precompile is live at 0x100 (Odyssey mode).
#
# Exits 0 on success. Exits 1 if anvil is unreachable or if the precompile
# probe returns anything other than the expected 32-byte 0x01 result.
#
# The P256 precompile check is critical: anvil --odyssey with an unsupported
# flag (e.g., foundry >= 1.7.x) starts but ignores --odyssey silently. The
# probe catches that case rather than letting the e2e silently skip AA23.
#
# Usage:
#   .github/scripts/wait-for-anvil.sh [max_seconds] [rpc_url]
#
# Arguments:
#   max_seconds — optional, default 30
#   rpc_url     — optional, default http://127.0.0.1:8545

set -euo pipefail

MAX_SECONDS="${1:-30}"
RPC_URL="${2:-http://127.0.0.1:8545}"

# ── Wait for RPC availability ────────────────────────────────────────────────
echo "Waiting up to ${MAX_SECONDS}s for anvil at ${RPC_URL}..."
for _ in $(seq 1 "${MAX_SECONDS}"); do
  if cast chain-id --rpc-url "${RPC_URL}" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

cast chain-id --rpc-url "${RPC_URL}" \
  || { echo "::error::anvil did not become reachable at ${RPC_URL}"; exit 1; }

# ── Assert P256 precompile at 0x100 (Odyssey flag active) ───────────────────
# Standard P256 verify test vector: this exact call should return 0x01 when
# the WebAuthn/P256 precompile is present. See account-service e2e docs.
PROBE=$(cast call 0x0000000000000000000000000000000000000100 \
  0x0b92600a3fc4f95111f4db01f5fff1d12fe27e40eb0d5ed003eca1746f890f9b881b0bf21e93b9d34dad9aa4258ebec86511cd417a77436689005006fef395db57e868579b1a3910ed9c8749f92948479afb2ff15c4904be4528ac00f3262a02946ae9bb523d43b8fbbe919389395edcacc95308085c450db20e3c0149a6b415a13929f9cf60c8b9f706c77cbca623dd430029547228f6315345f706c1b35709 \
  --rpc-url "${RPC_URL}" || true)

EXPECTED="0x0000000000000000000000000000000000000000000000000000000000000001"
if [ "${PROBE}" != "${EXPECTED}" ]; then
  echo "::error::P256 precompile absent at 0x100 (got '${PROBE}') — anvil --odyssey not active"
  exit 1
fi

echo "Anvil ready at ${RPC_URL} with P256 precompile confirmed at 0x100"
