#!/bin/bash
# Start all backend services for testnet development (local servers, remote chains)
# Requires: docker (for postgres), ADMIN_SECRET_KEY in backend/.env

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
REPO_ROOT="$(cd "$BACKEND_DIR/../.." && pwd)"

load_env_file() {
  local env_file="$1"
  if [ -f "$env_file" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$env_file"
    set +a
  fi
}

load_env_file "$REPO_ROOT/.env"
ROOT_L1_RPC_URL_TESTNET="${L1_RPC_URL_TESTNET:-}"
load_env_file "$BACKEND_DIR/.env"
if [ -z "${L1_RPC_URL_TESTNET:-}" ] && [ -n "$ROOT_L1_RPC_URL_TESTNET" ]; then
  L1_RPC_URL_TESTNET="$ROOT_L1_RPC_URL_TESTNET"
fi

NETWORK="testnet"
AZTEC_NODE_URL="${AZTEC_NODE_URL:-https://v4.testnet.rpc.aztec-labs.com}"
L1_CHAIN_ID_TESTNET="${L1_CHAIN_ID_TESTNET:-11155111}"
# The document every profile-mode consumer here boots from (config-service below).
CONFIG_PROFILE_URL="http://localhost:8083/profiles/staging-v5.json"
CONFIG_EXPECTED_PROFILE_ID="staging-v5"

# Diagnostic: print the account-service boot values and exit before any requirement
# check or side effect (docker, port kills, DB writes). Allowlisted output only —
# never the assembled env, which carries the domain-owner root key.
if [ "${1:-}" = "--print-account-service-env" ]; then
  echo "CONFIG_PROFILE_URL=$CONFIG_PROFILE_URL"
  echo "CONFIG_EXPECTED_PROFILE_ID=$CONFIG_EXPECTED_PROFILE_ID"
  echo "NETWORK=$NETWORK"
  echo "IS_TEST_MODE=true"
  echo "ALLOW_TEST_MODE=${ALLOW_TEST_MODE:-}"
  exit 0
fi

if [ -z "${L1_RPC_URL_TESTNET:-}" ] && [ -n "${L1_RPC_URL:-}" ] && [ "$L1_RPC_URL" != "http://localhost:8545" ]; then
  L1_RPC_URL_TESTNET="$L1_RPC_URL"
fi
if [ -z "${L1_RPC_URL_TESTNET:-}" ]; then
  echo "Error: L1_RPC_URL_TESTNET is required for testnet ENS/relayer services."
  echo "Set it to a Sepolia Ethereum RPC URL in .env or packages/backend/.env."
  echo "Do not use the Aztec node URL here; AZTEC_NODE_URL is already $AZTEC_NODE_URL."
  exit 1
fi

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
echo "Aztec node:  $AZTEC_NODE_URL"
echo "L1 RPC:      configured for Sepolia"
echo ""

# 1. Start PostgreSQL
echo "Starting PostgreSQL..."
(cd "$BACKEND_DIR" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
sleep 2

# 2. Create account-service DB if needed
echo "Ensuring DB tables exist..."
(docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE account_service" 2>/dev/null) || echo "  account_service DB already exists"

echo ""
echo "Starting services..."
echo "  Config Service     → localhost:8083 (committed profiles/staging-v5.json)"
echo "  OIDC JWK cron      → hourly OidcKeyRegistry sync (no port)"
echo "  Account Service    → localhost:5060 (opt-in; set a domain-owner key)"
echo ""

# Kill any existing processes on these ports
for port in 5060 8083; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done

sleep 1

# 3. Config service — serves the committed profiles/staging-v5.json, so a device
# build can boot in profile mode against the same document staging publishes.
# The leaf's package entry points at gitignored dist/, so build before serving: a clean checkout
# has none, and after a leaf edit the server would otherwise run code the checkout no longer has.
(cd "$BACKEND_DIR" && pnpm build:config-service) || {
  echo "@obsidion/config-service build failed"
  exit 1; }
(cd "$BACKEND_DIR/config-service" && \
  PORT=8083 pnpm exec tsx src/serve.ts) &
PID_CONFIG=$!
# Probe the document itself, not just the port: a server that exits during boot would otherwise
# leave the launcher reporting every service started.
for _ in $(seq 1 20); do
  curl -sf -m 3 "$CONFIG_PROFILE_URL" >/dev/null 2>&1 && break
  sleep 1
done
curl -sf -m 3 "$CONFIG_PROFILE_URL" >/dev/null 2>&1 || {
  echo "config-service did not serve profiles/staging-v5.json on 8083"
  kill $PID_CONFIG 2>/dev/null
  exit 1; }

# Account service (oxide name-claim signer + a1 gasless stack). Opt-in twice over:
# a domainOwner key the oxide Registry trusts (raw key or KMS arn — the service
# accepts exactly one) AND an exported ALLOW_TEST_MODE=true. The second is the
# service's own public-chain guard: the profile pins Sepolia while this runs
# IS_TEST_MODE=true (App-Attest pass-through, rate limits off), and that bypass on
# a public chain must stay a per-run operator choice — never baked into a launcher
# that listens on all interfaces with a Registry-trusted key. Addresses come from
# the profile served above. Set ENABLED_SERVICES=domain,paymaster,bundler for the
# full a1 path.
PID_ACCOUNT=
if [ -z "${OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY:-}" ] && [ -z "${OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN:-}" ]; then
  echo "  (account-service skipped — set OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY or _KMS_KEY_ARN to enable)"
elif [ "${ALLOW_TEST_MODE:-}" != "true" ]; then
  echo "  (account-service skipped — export ALLOW_TEST_MODE=true to run the test-mode signer against Sepolia)"
else
  (cd "$BACKEND_DIR/account-service" && \
    DATABASE_URL="postgresql://postgres:postgres@localhost:5433/account_service" \
    pnpm db:migrate >/dev/null 2>&1 || true; \
    PORT=5060 \
    IS_TEST_MODE=true \
    ALLOW_TEST_MODE=true \
    ENABLED_SERVICES="${ACCOUNT_SERVICE_ENABLED:-domain}" \
    CONFIG_PROFILE_URL="$CONFIG_PROFILE_URL" \
    CONFIG_EXPECTED_PROFILE_ID="$CONFIG_EXPECTED_PROFILE_ID" \
    NETWORK="$NETWORK" \
    OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY="${OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY:-}" \
    OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN="${OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN:-}" \
    DATABASE_URL="postgresql://postgres:postgres@localhost:5433/account_service" \
    pnpm exec tsx app.ts) &
  PID_ACCOUNT=$!
fi

# 4. Start the OIDC JWK sync cron in background (boots from the profile served above)
(cd "$BACKEND_DIR/oidc-jwk-cron" && \
  NETWORK=$NETWORK \
  AZTEC_NODE_URL=$AZTEC_NODE_URL \
  CONFIG_PROFILE_URL=$CONFIG_PROFILE_URL \
  CONFIG_EXPECTED_PROFILE_ID=$CONFIG_EXPECTED_PROFILE_ID \
  pnpm exec tsx jwk-cron.ts) &
PID_JWK_CRON=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Config Service   PID: $PID_CONFIG"
echo "  OIDC JWK cron    PID: $PID_JWK_CRON"
[ -n "$PID_ACCOUNT" ] && echo "  Account Service  PID: $PID_ACCOUNT"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_JWK_CRON $PID_CONFIG $PID_ACCOUNT 2>/dev/null; exit" SIGINT SIGTERM
wait
