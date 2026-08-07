#!/usr/bin/env bash
# Poll the Aztec sandbox until node_getVersion answers, dumping the tail of its log
# on timeout — a backgrounded sandbox stops writing to the step that launched it, so
# the log file is the only diagnosis left.
#
# Usage: [AZTEC_LOG_FILE=…] wait-for-sandbox.sh [max-seconds]

set -euo pipefail

MAX_SECONDS="${1:-120}"
LOG_FILE="${AZTEC_LOG_FILE:-/tmp/aztec-sandbox.log}"

for i in $(seq 1 "${MAX_SECONDS}"); do
  if curl -s -X POST http://localhost:8080 \
       -H "Content-Type: application/json" \
       -d '{"jsonrpc":"2.0","method":"node_getVersion","params":[],"id":1}' \
       2>/dev/null | grep -q "result"; then
    echo "Sandbox ready after ~${i}s"
    exit 0
  fi
  sleep 1
done

echo "::error::Aztec sandbox did not become ready within ${MAX_SECONDS}s"
if [ -f "${LOG_FILE}" ]; then
  tail -200 "${LOG_FILE}"
fi
exit 1
