#!/usr/bin/env bash
# wait-for-sandbox.sh — Poll the Aztec sandbox until it reports a version.
#
# Polls the JSON-RPC endpoint at http://localhost:8080 for node_getVersion.
# Exits 0 as soon as the sandbox responds with "result". Exits 1 if the
# sandbox does not become ready within the timeout.
#
# Usage:
#   .github/scripts/wait-for-sandbox.sh [max_seconds]
#
# Arguments:
#   max_seconds — optional, default 120. Maximum seconds to wait.
#
# Example (from a workflow step):
#   - name: Wait for sandbox readiness
#     run: .github/scripts/wait-for-sandbox.sh 120

set -euo pipefail

MAX_SECONDS="${1:-120}"
LOG_FILE="${AZTEC_LOG_FILE:-/tmp/aztec-sandbox.log}"

echo "Waiting up to ${MAX_SECONDS}s for Aztec sandbox at http://localhost:8080..."

for i in $(seq 1 "${MAX_SECONDS}"); do
  if curl -s -X POST http://localhost:8080 \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"node_getVersion","params":[],"id":1}' \
       2>/dev/null | grep -q "result"; then
    echo "Sandbox is ready after ~${i}s"
    exit 0
  fi
  if [ "${i}" -eq "${MAX_SECONDS}" ]; then
    echo "::error::Aztec sandbox did not become ready within ${MAX_SECONDS}s"
    if [ -f "${LOG_FILE}" ]; then
      echo "--- last 200 lines of ${LOG_FILE} ---"
      tail -200 "${LOG_FILE}" || true
    fi
    exit 1
  fi
  sleep 1
done
