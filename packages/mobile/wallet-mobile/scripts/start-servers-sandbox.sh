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
(cd "$BACKEND_DIR" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
sleep 2

# 2. Create tables if needed
echo "Ensuring DB tables exist..."
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  npx tsx src/scripts/create_tables.ts 2>/dev/null) || echo "  Tables already exist"

echo ""
echo "Starting services..."
echo "  Email Registry      → localhost:5010"
echo "  Fees Service        → localhost:5040"
echo "  Address Registry    → localhost:8082"
echo "  Account Service     → localhost:5060"
echo ""

# Kill any existing processes on these ports
for port in 5010 5040 5060 8082; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done

sleep 1

# 3. Start address registry first — other services fetch L1 addresses from it
(cd "$BACKEND_DIR/address-registry" && \
  PORT=8082 \
  OXIDE_SANDBOX_MANIFEST_PATH="${OXIDE_SANDBOX_MANIFEST_PATH:-sandbox.json}" \
  npx tsx serve.ts) &
PID_ADDR=$!
sleep 2

# 4. Start all other services in background
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_EMAIL=$!

(cd "$BACKEND_DIR/fees" && \
  PORT=5040 NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_FEES=$!

(cd "$BACKEND_DIR/account-service" && \
  if [ -f .env.sandbox ]; then set -a; . ./.env.sandbox; set +a; fi; \
  PORT="${PORT:-5060}" \
  OXIDE_ACCOUNT_L1_RPC_URL="${OXIDE_ACCOUNT_L1_RPC_URL:-http://localhost:8555}" \
  npx tsx app.ts) &
PID_ACCOUNT=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Email Registry   PID: $PID_EMAIL"
echo "  Fees Service     PID: $PID_FEES"
echo "  Address Registry PID: $PID_ADDR"
echo "  Account Service  PID: $PID_ACCOUNT"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_FEES $PID_ADDR $PID_ACCOUNT 2>/dev/null; exit" SIGINT SIGTERM
wait
