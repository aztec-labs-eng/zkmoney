#!/bin/bash
# Clean all backend databases (PostgreSQL + file-based stores)

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
REPO_ROOT="$(cd "$BACKEND_DIR/../.." && pwd)"
SANDBOX_ENV_DIR="$REPO_ROOT/packages/tooling/sandbox-env"
NETWORK="${1:-sandbox}"

echo "Cleaning databases for network: $NETWORK"
echo ""

# 1. Clean account-service (Postgres)
echo "Cleaning PostgreSQL (account-service)..."
(cd "$BACKEND_DIR/account-service" && \
 docker compose exec -T postgres psql -U postgres -c "DROP DATABASE IF EXISTS account_service" && \
 docker compose exec -T postgres psql -U postgres -c "CREATE DATABASE account_service" && \
 echo "  Account service DB reset") 2>/dev/null || echo "  Account service DB not available (is docker running?)"

# 2. Clean oxide-relayer sweeper state (out-of-tree sqlite)
rm -f "$SANDBOX_ENV_DIR/oxide-relayer/runtime/"oxide-relayer.*.sqlite3*
echo "  Oxide relayer state cleaned"

# 3. Clean resolver-service LMDB (scan cursor). After a harness `make reset` the L2 tip rewinds
# and a stale cursor fails closed ("chain tip is over 64 blocks behind the scan cursor").
rm -rf "$SANDBOX_ENV_DIR/resolver-service/data"
echo "  Resolver LMDB cleaned"

# Dual-rollup harness: --v4 runs from the migration-v4 worktree and keeps its own DBs there.
V4_TREE="${V4_TREE:-$REPO_ROOT/../obsidion-wallet-migration-v4}"
if [ -d "$V4_TREE/packages/backend" ]; then
  rm -f "$V4_TREE/packages/backend/oxide-relayer/runtime/"oxide-relayer.*.sqlite3*
  rm -rf "$V4_TREE/packages/backend/resolver-service/data"
  echo "  v4 worktree resolver+relayer state cleaned"
fi

echo ""
echo "Done. All $NETWORK data cleared."
echo "Restart start-servers-sandbox.sh (--v4 / --v5) so the resolver resyncs from tip."
echo ""
echo "Usage: $0 [sandbox|testnet]"
