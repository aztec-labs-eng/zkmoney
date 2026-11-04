#!/usr/bin/env bash
# Runs the pot's Noir tests: the pure rules in pot/lib, then the TXE tests in pot/pot_contract.
# The TXE deploys compiled artifacts from each crate's target/, so TestToken and the pot are compiled
# in place first (SKIP_COMPILE=1 reuses them). Extra arguments go to `aztec-nargo test`, e.g. a
# test name filter. Needs the pinned Aztec toolchain (`aztec`, `aztec-nargo`, `aztec-txe`) and nc.
set -euo pipefail

CONTRACTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../contracts" && pwd)"
export AZTEC_VERSIONED=1

for tool in aztec aztec-nargo aztec-txe nc; do
  command -v "$tool" >/dev/null 2>&1 || { echo "$tool not found on PATH" >&2; exit 1; }
done

(cd "$CONTRACTS_DIR/pot/lib" && aztec-nargo test --silence-warnings)

if [[ "${SKIP_COMPILE:-0}" != "1" ]]; then
  (cd "$CONTRACTS_DIR/test_token" && aztec compile --silence-warnings)
  (cd "$CONTRACTS_DIR/pot/pot_contract" && aztec compile --silence-warnings)
fi

# A port of its own, so concurrent runs on one host do not share a TXE.
port=""
for _ in $(seq 1 50); do
  candidate=$((20000 + RANDOM % 20000))
  if ! nc -z 127.0.0.1 "$candidate" >/dev/null 2>&1; then
    port="$candidate"
    break
  fi
done
[[ -n "$port" ]] || { echo "no free port for the TXE" >&2; exit 1; }

LOG_LEVEL="${LOG_LEVEL:-error}" TXE_PORT="$port" aztec-txe &
txe_pid=$!
trap 'kill "$txe_pid" >/dev/null 2>&1 || true' EXIT

polls=0
until nc -z 127.0.0.1 "$port" >/dev/null 2>&1; do
  kill -0 "$txe_pid" >/dev/null 2>&1 || { echo "TXE exited before listening on $port" >&2; exit 1; }
  ((polls++ < 600)) || { echo "TXE did not listen on $port within 120 s" >&2; exit 1; }
  sleep 0.2
done

export NARGO_FOREIGN_CALL_TIMEOUT=300000
cd "$CONTRACTS_DIR/pot/pot_contract"
aztec-nargo test --silence-warnings --oracle-resolver "http://127.0.0.1:$port" "$@"
