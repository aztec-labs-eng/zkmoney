#!/bin/bash
# Start all backend services for testnet development (local servers, remote chains)
# Requires: docker (for postgres), ADMIN_SECRET_KEY in backend/.env

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
NETWORK="testnet"
AZTEC_NODE_URL="https://v4.testnet.rpc.aztec-labs.com"
# Point every service at the *local* address registry below (port 8082)
# instead of the default public registry.obsidion.xyz/addresses, whose
# 0.1.0/emailRegistry entry is stale (0x1c44...) versus this checkout's
# packages/backend/address-registry/deployed-contracts.json (0x1759...).
ADDRESS_REGISTRY_URL="http://localhost:8082"

echo "Starting backend services for $NETWORK..."
echo "Backend dir: $BACKEND_DIR"
echo "Aztec node:  $AZTEC_NODE_URL"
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
(docker exec -i ens-gateway-db psql -U postgres -d ens_gateway < \
  "$BACKEND_DIR/ens-gateway/src/db/migrations/002_attest_keys_use_tagging_key.sql" 2>/dev/null) || echo "  ENS gateway migration 002 already applied"
(docker exec -i ens-gateway-db psql -U postgres -d ens_gateway < \
  "$BACKEND_DIR/ens-gateway/src/db/migrations/003_create_stealth_addresses.sql" 2>/dev/null) || echo "  ENS gateway migration 003 already applied"
(docker exec -i ens-gateway-db psql -U postgres -d ens_gateway < \
  "$BACKEND_DIR/ens-gateway/src/db/migrations/004_add_xmtp_identity.sql" 2>/dev/null) || echo "  ENS gateway migration 004 already applied"
(docker exec -i ens-gateway-db psql -U postgres -d ens_gateway < \
  "$BACKEND_DIR/ens-gateway/src/db/migrations/005_drop_stealth_tag.sql" 2>/dev/null) || echo "  ENS gateway migration 005 already applied"
(docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE bridge_relayer" 2>/dev/null) || echo "  bridge_relayer DB already exists"
(docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE account_service" 2>/dev/null) || echo "  account_service DB already exists"

echo ""
echo "Starting services..."
echo "  Address Registry    → localhost:8082"
echo "  Email Registry     → localhost:5010 (with JWK sync)"
echo "  Paylink Storage    → localhost:5020"
echo "  ENS Gateway        → localhost:5030"
echo "  Fees Service       → localhost:5040"
echo "  Bridge Relayer     → localhost:3457"
echo "  Account Service    → localhost:5060 (opt-in; set OXIDE_ACCOUNT_REGISTRY)"
echo ""

# Kill any existing processes on these ports
for port in 5010 5020 5030 5040 5060 8082 3457; do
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

(cd "$BACKEND_DIR/paylinkStorage" && \
  NETWORK=$NETWORK \
  npx tsx app.ts) &
PID_PAYLINK=$!

(cd "$BACKEND_DIR/ens-gateway" && \
  IS_TEST_MODE=true NETWORK=$NETWORK \
  AZTEC_NODE_URL=$AZTEC_NODE_URL \
  ADDRESS_REGISTRY_URL=$ADDRESS_REGISTRY_URL \
  L1_CHAIN_ID=11155111 \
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
  L1_CHAIN_ID=11155111 \
  npx tsx app.ts) &
PID_RELAYER=$!

echo ""
echo "All services started ($NETWORK)"
echo "  Address Registry PID: $PID_ADDR"
echo "  Email Registry   PID: $PID_EMAIL"
echo "  Paylink Storage  PID: $PID_PAYLINK"
echo "  ENS Gateway      PID: $PID_ENS"
echo "  Fees Service     PID: $PID_FEES"
echo "  Bridge Relayer   PID: $PID_RELAYER"
[ -n "$PID_ACCOUNT" ] && echo "  Account Service  PID: $PID_ACCOUNT"
echo ""
echo "Press Ctrl+C to stop all services"

trap "echo 'Stopping...'; kill $PID_EMAIL $PID_PAYLINK $PID_ENS $PID_FEES $PID_ADDR $PID_RELAYER $PID_ACCOUNT 2>/dev/null; exit" SIGINT SIGTERM
wait
