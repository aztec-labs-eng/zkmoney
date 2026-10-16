#!/usr/bin/env bash
# Poll the Aztec sandbox until node_getVersion answers, dumping the tail of its log
# on timeout — a backgrounded sandbox stops writing to the step that launched it, so
# the log file is the only diagnosis left. Once it answers, drop the L1 block timestamp
# interval its L1 deploy set (packages/tooling/sandbox-env/README.md).
#
# Usage: [AZTEC_LOG_FILE=…] [SANDBOX_L1_RPC_URL=…] wait-for-sandbox.sh [max-seconds]

set -euo pipefail

MAX_SECONDS="${1:-120}"
LOG_FILE="${AZTEC_LOG_FILE:-/tmp/aztec-sandbox.log}"
L1_RPC_URL="${SANDBOX_L1_RPC_URL:-http://127.0.0.1:8545}"

for i in $(seq 1 "${MAX_SECONDS}"); do
  if curl -s -X POST http://localhost:8080 \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"node_getVersion","params":[],"id":1}' \
       2>/dev/null | grep -q "result"; then
    echo "Sandbox ready after ~${i}s"
    if ! curl -sf -m 5 -X POST "${L1_RPC_URL}" \
         -H "Content-Type: application/json" \
         -d '{"jsonrpc":"2.0","method":"anvil_removeBlockTimestampInterval","params":[],"id":1}' \
         | grep -q '"result"'; then
      echo "::error::Could not remove anvil's block timestamp interval at ${L1_RPC_URL}"
      exit 1
    fi
    exit 0
  fi
  sleep 1
done

echo "::error::Aztec sandbox did not become ready within ${MAX_SECONDS}s"
if [ -f "${LOG_FILE}" ]; then
  tail -200 "${LOG_FILE}"
fi
exit 1
