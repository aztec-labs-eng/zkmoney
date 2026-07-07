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
if [ -z "${L1_RPC_URL_TESTNET:-}" ] && [ -n "${L1_RPC_URL:-}" ] && [ "$L1_RPC_URL" != "http://localhost:8545" ]; then
  L1_RPC_URL_TESTNET="$L1_RPC_URL"
fi
if [ -z "${L1_RPC_URL_TESTNET:-}" ]; then
  echo "Error: L1_RPC_URL_TESTNET is required for testnet ENS/relayer services."
  echo "Set it to a Sepolia Ethereum RPC URL in .env or packages/backend/.env."
  echo "Do not use the Aztec node URL here; AZTEC_NODE_URL is already $AZTEC_NODE_URL."
  exit 1
fi
# Point every service at the *local* address registry below (port 8082)
# instead of the default public registry.obsidion.xyz/addresses, whose
# 0.1.0/oidcKeyRegistry entry is stale (0x1c44...) versus this checkout's
# packages/backend/address-registry/deployed-contracts.json (0x1759...).
ADDRESS_REGISTRY_URL="http://localhost:8082"

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
echo "Aztec node:  $AZTEC_NODE_URL"
echo "L1 RPC:      configured for Sepolia"
echo ""

# 1. Start PostgreSQL
echo "Starting PostgreSQL..."
(cd "$BACKEND_DIR/email-registry" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
(cd "$BACKEND_DIR" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
sleep 2

# 2. Create tables if needed
echo "Ensuring DB tables exist..."
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  npx tsx src/scripts/create_tables.ts 2>/dev/null) || echo "  Tables already exist"
(docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE account_service" 2>/dev/null) || echo "  account_service DB already exists"

echo ""
echo "Starting services..."
echo "  Address Registry    → localhost:8082"
echo "  Email Registry     → localhost:5010 (with JWK sync)"
echo "  Fees Service       → localhost:5040"
echo "  Account Service    → localhost:5060 (opt-in; set OXIDE_ACCOUNT_REGISTRY)"
echo ""

# Kill any existing processes on these ports
for port in 5010 5040 5060 8082; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done

sleep 1

# 3. Start address registry first — other services fetch addresses from it
(cd "$BACKEND_DIR/address-registry" && \
  PORT=8082 npx tsx serve.ts) &
PID_ADDR=$!
sleep 2

# Account service (oxide name-claim signer + a1 gasless stack). Opt-in: it needs an
# oxide-deployed Registry address (Q2a — injected, not self-deployed) and a
# domainOwner key the Registry trusts, so it only starts when OXIDE_ACCOUNT_REGISTRY
# is set. Set ENABLED_SERVICES=domain,paymaster,bundler for the full a1 path.
PID_ACCOUNT=
if [ -n "$OXIDE_ACCOUNT_REGISTRY" ]; then
  (cd "$BACKEND_DIR/account-service" && \
    DATABASE_URL="postgresql://postgres:postgres@localhost:5433/account_service" \
    pnpm db:migrate >/dev/null 2>&1 || true; \
    PORT=5060 \
    IS_TEST_MODE=true \
    ENABLED_SERVICES="${ACCOUNT_SERVICE_ENABLED:-domain}" \
    OXIDE_ACCOUNT_CHAIN_ID=11155111 \
    OXIDE_ACCOUNT_REGISTRY="$OXIDE_ACCOUNT_REGISTRY" \
    OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY="$OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY" \
    DATABASE_URL="postgresql://postgres:postgres@localhost:5433/account_service" \
    npx tsx app.ts) &
  PID_ACCOUNT=$!
else
  echo "  (account-service skipped — set OXIDE_ACCOUNT_REGISTRY to enable)"
fi

# 4. Start all other services in background
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  NETWORK=$NETWORK \
  AZTEC_NODE_URL=$AZTEC_NODE_URL \
  ADDRESS_REGISTRY_URL=$ADDRESS_REGISTRY_URL \
  npx tsx app.ts) &
PID_EMAIL=$!

(cd "$BACKEND_DIR/fees" && \
  PORT=5040 NETWORK=$NETWORK \
  ADDRESS_REGISTRY_URL=$ADDRESS_REGISTRY_URL \
  npx tsx app.ts) &
PID_FEES=$!

# Oxide relayer (SIPA deposit sweeper + zero-tip L2->L1 withdrawal finalizer),
# built + run out-of-tree from vendor/oxide via its own run.sh — NOT a pnpm
# workspace member. Opt-in: needs a funded Sepolia key in the shell env or
# packages/backend/oxide-relayer/.env; skipped otherwise.
PID_RELAYER=
if [ -n "${L1_PRIVATE_KEY:-}" ] || [ -f "$BACKEND_DIR/oxide-relayer/.env" ]; then
  ("$BACKEND_DIR/oxide-relayer/run.sh") &
  PID_RELAYER=$!
else
  echo "  (oxide-relayer skipped — set L1_PRIVATE_KEY or create oxide-relayer/.env to enable SIPA sweeps + withdrawal finalization)"
fi

echo ""
echo "All services started ($NETWORK)"
echo "  Address Registry PID: $PID_ADDR"
echo "  Email Registry   PID: $PID_EMAIL"
echo "  Fees Service     PID: $PID_FEES"
[ -n "$PID_ACCOUNT" ] && echo "  Account Service  PID: $PID_ACCOUNT"
[ -n "$PID_RELAYER" ] && echo "  Oxide Relayer    PID: $PID_RELAYER"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_FEES $PID_ADDR $PID_ACCOUNT $PID_RELAYER 2>/dev/null; exit" SIGINT SIGTERM
wait
