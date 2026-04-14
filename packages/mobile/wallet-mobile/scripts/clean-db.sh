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

# 3. Clean ENS gateway (Postgres)
echo "Cleaning PostgreSQL (ens-gateway)..."
(docker exec -i ens-gateway-db psql -U postgres -c "DROP DATABASE IF EXISTS ens_gateway" && \
 docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE ens_gateway" && \
 echo "  ENS gateway DB reset") 2>/dev/null || echo "  ENS gateway DB not available (is docker running?)"

# 4. Clean bridge-relayer (Postgres)
echo "Cleaning PostgreSQL (bridge-relayer)..."
(docker exec -i ens-gateway-db psql -U postgres -c "DROP DATABASE IF EXISTS bridge_relayer" && \
 docker exec -i ens-gateway-db psql -U postgres -c "CREATE DATABASE bridge_relayer" && \
 echo "  Bridge relayer DB reset") 2>/dev/null || echo "  Bridge relayer DB not available (is docker running?)"

# 5. Clean relayer PXE state
rm -rf "$BACKEND_DIR/bridge-relayer/pxe-"*
echo "  Bridge relayer PXE state cleaned"

# 6. Clean sender-discovery (Postgres)
echo "Cleaning PostgreSQL (sender-discovery)..."
(docker exec -i sender-discovery-db psql -U postgres -d sender_discovery -c "DELETE FROM transfers; DELETE FROM devices;" && \
 echo "  Sender discovery DB cleaned") 2>/dev/null || echo "  Sender discovery DB not available"

echo ""
echo "Done. All $NETWORK data cleared."
echo "Run start-servers-$NETWORK.sh to recreate tables and re-seed."
echo ""
echo "Usage: $0 [sandbox|testnet]"
