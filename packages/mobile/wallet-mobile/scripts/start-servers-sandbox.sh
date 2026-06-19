#!/bin/bash
# Start all backend services for sandbox development
# Requires: docker (for postgres), aztec sandbox running on localhost:8080

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
NETWORK="sandbox"

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
echo ""

# Backend services import compiled @obsidion/sdk → @obsidion/contracts dist output.
CONTRACTS_DIST="$BACKEND_DIR/../contracts/dist/index.js"
SDK_DIST="$BACKEND_DIR/../sdk/dist/index.js"
if [ ! -f "$CONTRACTS_DIST" ] || [ ! -f "$SDK_DIST" ]; then
  echo "Building @obsidion/sdk (missing compiled contracts/sdk dist)..."
  (cd "$BACKEND_DIR" && pnpm build:sdk)
  echo ""
fi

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
echo "  Email Registry      → localhost:5010"
echo "  Paylink Storage     → localhost:5020"
echo "  ENS Gateway         → localhost:5030"
echo "  Fees Service        → localhost:5040"
echo "  Address Registry    → localhost:8082"
echo "  Bridge Relayer      → localhost:3457"
echo ""

# Kill any existing processes on these ports
for port in 5010 5020 5030 5040 8082 3457; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done

# Clean stale relayer/PXE state from previous runs
rm -rf "$BACKEND_DIR/bridge-relayer/pxe-"*
rm -rf "$BACKEND_DIR/ens-gateway/data/stealth-addresses.json"
sleep 1

# 3. Start address registry first — ens-gateway and bridge-relayer fetch L1 addresses from it
(cd "$BACKEND_DIR/address-registry" && \
  PORT=8082 npx tsx serve.ts) &
PID_ADDR=$!
sleep 2

# 4. Start all other services in background
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_EMAIL=$!

(cd "$BACKEND_DIR/paylinkStorage" && \
  NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_PAYLINK=$!

(cd "$BACKEND_DIR/ens-gateway" && \
  IS_TEST_MODE=true NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_ENS=$!

(cd "$BACKEND_DIR/fees" && \
  PORT=5040 NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_FEES=$!

(cd "$BACKEND_DIR/bridge-relayer" && \
  NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_RELAYER=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Email Registry   PID: $PID_EMAIL"
echo "  Paylink Storage  PID: $PID_PAYLINK"
echo "  ENS Gateway      PID: $PID_ENS"
echo "  Fees Service     PID: $PID_FEES"
echo "  Address Registry PID: $PID_ADDR"
echo "  Bridge Relayer   PID: $PID_RELAYER"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_PAYLINK $PID_ENS $PID_FEES $PID_ADDR $PID_RELAYER 2>/dev/null; exit" SIGINT SIGTERM
wait
