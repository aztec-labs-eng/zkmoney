#!/bin/bash
# Clean all backend databases (PostgreSQL + file-based stores)

set -e

BACKEND_DIR="$(cd "$(dirname "$0")/../../../backend" && pwd)"
NETWORK="${1:-sandbox}"

echo "Cleaning databases for network: $NETWORK"
echo ""

# 1. Clean PostgreSQL (email-registry)
echo "Cleaning PostgreSQL (email-registry)..."
DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" \
  npx tsx -e "
import pg from 'pg';
const p = new pg.Pool({connectionString: process.env.DATABASE_URL});
p.query('DELETE FROM jwk_ids')
  .then(() => p.query('DELETE FROM escrow_records'))
  .then(() => { console.log('  PostgreSQL cleaned'); return p.end() })
  .catch((e) => { console.error('  PostgreSQL not available:', e.message); p.end() })
" 2>/dev/null || echo "  PostgreSQL not available (is docker running?)"

# 2. Clean account-service (Postgres)
echo "Cleaning PostgreSQL (account-service)..."
(docker exec -i ens-gateway-db psql -U postgres -c "DROP DATABASE IF EXISTS account_service" && \
 docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE account_service" && \
 echo "  Account service DB reset") 2>/dev/null || echo "  Account service DB not available (is docker running?)"

# 3. Clean oxide-relayer sweeper state (out-of-tree sqlite)
rm -f "$BACKEND_DIR/oxide-relayer/runtime/"oxide-relayer.*.sqlite3*
echo "  Oxide relayer state cleaned"

# 4. Clean resolver-service LMDB (scan cursor). After a harness `make reset` the L2 tip rewinds
# and a stale cursor fails closed ("chain tip is over 64 blocks behind the scan cursor").
rm -rf "$BACKEND_DIR/resolver-service/data"
echo "  Resolver LMDB cleaned"

# Dual-rollup harness: --v4 runs from the migration-v4 worktree and keeps its own DBs there.
REPO_ROOT="$(cd "$BACKEND_DIR/../.." && pwd)"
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
