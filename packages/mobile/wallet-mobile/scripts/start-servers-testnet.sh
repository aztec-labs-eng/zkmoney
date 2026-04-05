#!/bin/bash
# Start all backend services for testnet development
# Requires: docker (for postgres), ADMIN_SECRET_KEY in backend/.env

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
NETWORK="testnet"

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
echo ""

# 1. Start PostgreSQL
echo "Starting PostgreSQL..."
(cd "$BACKEND_DIR/email-registry" && docker compose up -d 2>/dev/null) || echo "  Docker not available or already running"
sleep 2

# 2. Create tables if needed
echo "Ensuring DB tables exist..."
(cd "$BACKEND_DIR/email-registry" && \
  DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  npx tsx src/scripts/create_tables.ts 2>/dev/null) || echo "  Tables already exist"

echo ""
echo "Starting services..."
echo "  Email Registry   → localhost:5010 (with JWK sync)"
echo "  Paylink Storage  → localhost:5020"
echo "  ENS Gateway      → localhost:5030"
echo "  Address Registry → localhost:8082"
echo ""

# Kill any existing processes on these ports
for port in 5010 5020 5030 8082; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done
sleep 1

# 3. Start all services in background (cd into each dir for proper dep resolution)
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
  TAG_RESOLVER_ONLY=true IS_TEST_MODE=true NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_ENS=$!

(cd "$BACKEND_DIR/address-registry" && \
  PORT=8082 npx tsx serve.ts) &
PID_ADDR=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Email Registry   PID: $PID_EMAIL"
echo "  Paylink Storage  PID: $PID_PAYLINK"
echo "  ENS Gateway      PID: $PID_ENS"
echo "  Address Registry PID: $PID_ADDR"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_PAYLINK $PID_ENS $PID_ADDR 2>/dev/null; exit" SIGINT SIGTERM
wait
