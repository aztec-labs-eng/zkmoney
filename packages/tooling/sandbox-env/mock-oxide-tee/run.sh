#!/usr/bin/env bash
# Runs the mock oxide TEE/enclave — @oxide/tee-enclave's real runtime driven by a synthetic
# attestation provider — plus tee-proxy fronting it on HTTP. Both run directly in the pnpm
# workspace realm via tsx: unlike the resolver-service/oxide-relayer out-of-tree pattern,
# @oxide/tee-enclave is already pnpm-buildable (see
# packages/oxide-build/scripts/build-oxide-tee.mjs) and tee-proxy has zero runtime dependencies,
# so neither needs a separate yarn-realm copy.
#
# Usage:
#   ./run.sh
#   Config comes from .env.sandbox (written by deploySandboxOxide.ts), or from the file
#   MOCK_TEE_ENV_FILE names. One enclave serves every bridge of the deployment.
set -euo pipefail

SERVICE_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SERVICE_DIR" rev-parse --show-toplevel)"
SANDBOX_ENV_DIR="$(cd "$SERVICE_DIR/.." && pwd)"
TEE_PROXY="$REPO_ROOT/vendor/oxide/yarn-project/tee-proxy/src/proxy.ts"

ENV_FILE="${MOCK_TEE_ENV_FILE:-$SERVICE_DIR/.env.sandbox}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  . "$ENV_FILE"
  set +a
fi

: "${OXIDE_TEE_LISTEN_PORT:=5001}"
: "${OXIDE_PROXY_HTTP_PORT:=5071}"
: "${OXIDE_PROXY_TCP_PORT:=5001}"
export OXIDE_TEE_LISTEN_PORT OXIDE_PROXY_HTTP_PORT OXIDE_PROXY_TCP_PORT

# @oxide/tee-enclave, @oxide/oxide-client, and @oxide/l1-contracts (needed here and by the
# subsequent registration step) export gitignored dest/ output — idempotent, sentinel-gated, so
# this is a no-op once already built.
node "$REPO_ROOT/packages/oxide-build/scripts/build-oxide-tee.mjs"

(cd "$SANDBOX_ENV_DIR" && npx tsx mock-oxide-tee/index.ts) &
ENCLAVE_PID=$!

(cd "$SANDBOX_ENV_DIR" && npx tsx "$TEE_PROXY") &
PROXY_PID=$!

trap 'kill "$ENCLAVE_PID" "$PROXY_PID" 2>/dev/null || true' EXIT
wait
