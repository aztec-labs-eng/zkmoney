#!/usr/bin/env bash
# Runs the resolver service (@obsidion/resolver-service, packages/backend/resolver-service: the CCIP deposit-address
# gateway and SIPA watcher) against the local sandbox, from the workspace package's build: run `pnpm build:backend`
# first. Its store lives in ./data (gitignored).
#
# Usage:
#   ./run.sh
#   Config comes from .env.sandbox (written by deploySandboxOxide.ts).
set -euo pipefail

SERVICE_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SERVICE_DIR" rev-parse --show-toplevel)"
PACKAGE_DIR="$REPO_ROOT/packages/backend/resolver-service"
[[ -f "$PACKAGE_DIR/dist/main.js" ]] || {
  echo "ERROR: $PACKAGE_DIR/dist/main.js is not built. Run: pnpm build:backend" >&2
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

# The store directory must exist. A relative one is this directory's, as before the service moved.
data_dir="${OXIDE_RESOLVER_DATA_DIR:-data/sandbox-resolver}"
[[ "$data_dir" == /* ]] || data_dir="$SERVICE_DIR/$data_dir"
mkdir -p "$data_dir"
export OXIDE_RESOLVER_DATA_DIR="$data_dir"
cd "$PACKAGE_DIR"
exec node dist/main.js
