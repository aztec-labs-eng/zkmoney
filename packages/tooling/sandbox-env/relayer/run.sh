#!/usr/bin/env bash
# Runs aztec-relay's relayer (vendor/aztec-relay/yarn-project/relayer) against the local sandbox: it runs the L1 call
# of each request on the sandbox's RelayLedger and claims its pay from the RelayVault. From the vendored build: run
# `pnpm --filter @obsidion/aztec-relay-build build:relayer` first. Its state lives in ./state (gitignored).
#
# Usage:
#   ./run.sh
#   Config comes from .env.sandbox (written by deploySandboxOxide.ts, and by rollSandboxPortal.ts for the ledger of
#   another rollup). A variable set in the environment wins.
#
# An Oxide withdrawal needs the mock enclave registered (start-servers-sandbox.sh --with-enclave). Every other relay
# runs without it.
set -euo pipefail

SERVICE_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SERVICE_DIR" rev-parse --show-toplevel)"
RELAYER_MAIN="$REPO_ROOT/vendor/aztec-relay/yarn-project/relayer/dest/main.js"
[[ -f "$RELAYER_MAIN" ]] || {
  echo "ERROR: $RELAYER_MAIN is not built. Run: pnpm --filter @obsidion/aztec-relay-build build:relayer" >&2
  exit 1
}
[[ "$#" -eq 0 ]] || { echo "usage: ./run.sh" >&2; exit 1; }

ENV_FILE="${ENV_FILE:-$SERVICE_DIR/.env.sandbox}"
if [[ -f "$ENV_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
    key="${line%%=*}"; val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ -z "$key" ]] && continue
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    if [[ -z "${!key:-}" ]]; then export "$key=$val"; fi
  done < "$ENV_FILE"
fi

: "${RELAY_LEDGER:?set RELAY_LEDGER, written to .env.sandbox by deploySandboxOxide.ts}"
# sandbox-up.sh's SDN fixture: the relayer screens every relay, against OFAC's own list when this is unset.
export OFAC_LIST_URL="${OFAC_LIST_URL:-http://127.0.0.1:5097/SDN.XML}"

# The state file's directory must exist. A relative path is this directory's.
state="${RELAYER_STATE_PATH:?set RELAYER_STATE_PATH, written to .env.sandbox by deploySandboxOxide.ts}"
[[ "$state" == /* ]] || state="$SERVICE_DIR/$state"
mkdir -p "$(dirname "$state")"
export RELAYER_STATE_PATH="$state"
exec node "$RELAYER_MAIN"
