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
(cd "$BACKEND_DIR/ens-gateway" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
sleep 2

# 2. Create tables if needed
echo "Ensuring DB tables exist..."
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  npx tsx src/scripts/create_tables.ts 2>/dev/null) || echo "  Tables already exist"
for migration in "$BACKEND_DIR"/ens-gateway/src/db/migrations/*.sql; do
  migration_name="$(basename "$migration")"
  (docker exec -i ens-gateway-db psql -U postgres -d ens_gateway < "$migration" 2>/dev/null) || \
    echo "  ENS gateway migration $migration_name already applied"
done
(docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE bridge_relayer" 2>/dev/null) || echo "  bridge_relayer DB already exists"

echo ""
echo "Starting services..."
echo "  Address Registry    → localhost:8082"
echo "  Email Registry     → localhost:5010 (with JWK sync)"
echo "  ENS Gateway        → localhost:5030"
echo "  Fees Service       → localhost:5040"
echo "  Bridge Relayer     → localhost:3457"
echo ""

# Kill any existing processes on these ports
for port in 5010 5030 5040 8082 3457; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done

# Clean stale relayer/PXE state from previous runs
rm -rf "$BACKEND_DIR/bridge-relayer/pxe-"*
rm -rf "$BACKEND_DIR/ens-gateway/data/stealth-addresses.json"
sleep 1

# 3. Start address registry first — other services fetch addresses from it
(cd "$BACKEND_DIR/address-registry" && \
  PORT=8082 npx tsx serve.ts) &
PID_ADDR=$!
sleep 2

# 4. Start all other services in background
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  NETWORK=$NETWORK \
  AZTEC_NODE_URL=$AZTEC_NODE_URL \
  ADDRESS_REGISTRY_URL=$ADDRESS_REGISTRY_URL \
  npx tsx app.ts) &
PID_EMAIL=$!

(cd "$BACKEND_DIR/ens-gateway" && \
  IS_TEST_MODE=true NETWORK=$NETWORK \
  AZTEC_NODE_URL=$AZTEC_NODE_URL \
  ADDRESS_REGISTRY_URL=$ADDRESS_REGISTRY_URL \
  L1_RPC_URL=$L1_RPC_URL_TESTNET \
  L1_RPC_URL_TESTNET=$L1_RPC_URL_TESTNET \
  L1_CHAIN_ID=$L1_CHAIN_ID_TESTNET \
  npx tsx app.ts) &
PID_ENS=$!

(cd "$BACKEND_DIR/fees" && \
  PORT=5040 NETWORK=$NETWORK \
  ADDRESS_REGISTRY_URL=$ADDRESS_REGISTRY_URL \
  npx tsx app.ts) &
PID_FEES=$!

(cd "$BACKEND_DIR/bridge-relayer" && \
  NETWORK=$NETWORK \
  AZTEC_NODE_URL=$AZTEC_NODE_URL \
  ADDRESS_REGISTRY_URL=$ADDRESS_REGISTRY_URL \
  L1_RPC_URL=$L1_RPC_URL_TESTNET \
  L1_RPC_URL_TESTNET=$L1_RPC_URL_TESTNET \
  L1_CHAIN_ID=$L1_CHAIN_ID_TESTNET \
  npx tsx app.ts) &
PID_RELAYER=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Address Registry PID: $PID_ADDR"
echo "  Email Registry   PID: $PID_EMAIL"
echo "  ENS Gateway      PID: $PID_ENS"
echo "  Fees Service     PID: $PID_FEES"
echo "  Bridge Relayer   PID: $PID_RELAYER"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_ENS $PID_FEES $PID_ADDR $PID_RELAYER 2>/dev/null; exit" SIGINT SIGTERM
wait
