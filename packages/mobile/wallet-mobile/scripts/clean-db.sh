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
p.query('DELETE FROM sub_hash_mappings')
  .then(() => p.query('DELETE FROM jwk_ids'))
  .then(() => p.query('DELETE FROM escrow_records'))
  .then(() => { console.log('  PostgreSQL cleaned'); return p.end() })
  .catch((e) => { console.error('  PostgreSQL not available:', e.message); p.end() })
" 2>/dev/null || echo "  PostgreSQL not available (is docker running?)"

# 2. Clean paylink storage
PAYLINK_DATA="$BACKEND_DIR/paylinkStorage/data/$NETWORK"
if [ -d "$PAYLINK_DATA" ]; then
  rm -rf "$PAYLINK_DATA"
  echo "  Paylink storage cleaned ($PAYLINK_DATA)"
else
  echo "  Paylink storage already clean"
fi

# 3. Clean ENS gateway / tag resolver
ENS_DATA="$BACKEND_DIR/ens-gateway/data/$NETWORK"
if [ -d "$ENS_DATA" ]; then
  rm -rf "$ENS_DATA"
  echo "  ENS gateway cleaned ($ENS_DATA)"
else
  echo "  ENS gateway already clean"
fi

echo ""
echo "Done. All $NETWORK data cleared."
echo ""
echo "Usage: $0 [sandbox|testnet]"
