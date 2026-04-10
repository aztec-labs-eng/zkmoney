#!/bin/bash
# Start all backend services for sandbox development
# Requires: docker (for postgres), aztec sandbox running on localhost:8080

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
NETWORK="sandbox"

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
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
(docker exec -i ens-gateway-db psql -U postgres -d ens_gateway < \
  "$BACKEND_DIR/ens-gateway/src/db/migrations/001_create_users_and_name_bindings.sql" 2>/dev/null) || echo "  ENS gateway tables already exist"

echo ""
echo "Starting services..."
echo "  Email Registry   → localhost:5010"
echo "  Paylink Storage  → localhost:5020"
echo "  ENS Gateway      → localhost:5030"
echo "  Address Registry → localhost:8082"
echo "  Bridge Relayer   → localhost:3457"
echo ""

# Kill any existing processes on these ports
for port in 5010 5020 5030 8082 3457; do
  lsof -ti:$port 2>/dev/null | xargs kill -9 2>/dev/null || true
done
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

# ADMIN_SECRET_KEY + ADMIN_ACCOUNT_ADDRESS: must match the deploy script's admin
# so the relayer uses the same account the mobile PXE already registers as sender.
# Use the same ADMIN_SECRET_KEY env var as `pnpm run:deploy` to share the admin.
(cd "$BACKEND_DIR/bridge-relayer" && \
  RELAYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  ADDRESS_REGISTRY_URL=http://localhost:8082 \
  ADMIN_SECRET_KEY=${ADMIN_SECRET_KEY:-} \
  ADMIN_ACCOUNT_ADDRESS=0x0827e1c11d75d31bcc3bd290573a496516a527a1ca8313f05c32340f9a64d2ff \
  IS_SANDBOX=true \
  npx tsx app.ts) &
PID_RELAYER=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Email Registry   PID: $PID_EMAIL"
echo "  Paylink Storage  PID: $PID_PAYLINK"
echo "  ENS Gateway      PID: $PID_ENS"
echo "  Address Registry PID: $PID_ADDR"
echo "  Bridge Relayer   PID: $PID_RELAYER"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_PAYLINK $PID_ENS $PID_ADDR $PID_RELAYER 2>/dev/null; exit" SIGINT SIGTERM
wait
