#!/usr/bin/env bash
#
# Apply a backend service's migrations against a throwaway Postgres and assert:
#   1. they apply cleanly from an empty database, through the service's own `pnpm db:migrate`
#   2. the resulting schema matches the committed src/db/schema.snapshot.sql
#   3. a second apply changes nothing — these runners rely on `IF NOT EXISTS` and, in
#      account-service's case, on swallowing "already exists" errors, so a migration that
#      is not actually idempotent fails only on the second run against a live database
#
# Usage: db-migration-check.sh <service-dir> [--update]
#          --update rewrites the snapshot instead of comparing against it
#
# pg_dump runs inside the container, so the client always matches the server and no
# postgresql-client is needed on the host.
set -euo pipefail

SERVICE_DIR="${1:?usage: db-migration-check.sh <service-dir> [--update]}"
MODE="${2:-check}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

[ -d "$SERVICE_DIR" ] || { echo "::error::no such service directory: $SERVICE_DIR"; exit 1; }

PKG=$(node -p "require('./$SERVICE_DIR/package.json').name")
SNAPSHOT="$SERVICE_DIR/src/db/schema.snapshot.sql"
DB_NAME=$(basename "$SERVICE_DIR" | tr - _)
IMAGE=postgres:16-alpine
CONTAINER="dbcheck-$DB_NAME-$$"
# 0 lets the kernel pick a free port; the dev and vitest databases already hold 5432-5435.
PORT=$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})')

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$CONTAINER" \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB="$DB_NAME" \
  -p "$PORT:5432" --tmpfs /var/lib/postgresql/data "$IMAGE" >/dev/null

deadline=$((SECONDS + 120))
until docker exec "$CONTAINER" pg_isready -U postgres -q 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::$IMAGE never became ready (120s)"
    docker logs "$CONTAINER" 2>&1 | tail -30
    exit 1
  fi
  sleep 1
done

export DATABASE_URL="postgres://postgres:postgres@localhost:$PORT/$DB_NAME"

# Dropped from the dump: comments, which carry the pg_dump and server version and would rot the
# snapshot on an image bump, and the \restrict/\unrestrict guards, whose nonce is random per run.
# public only: the `drizzle` ledger schema is migration infrastructure, and its shape changes
# between drizzle versions — the three-way count check below is what covers it.
dump() {
  docker exec "$CONTAINER" pg_dump -U postgres --schema-only --schema=public --no-owner --no-privileges "$DB_NAME" |
    grep -vE '^(--|\\(un)?restrict |CREATE SCHEMA public;|COMMENT ON SCHEMA public )' |
    grep -v '^[[:space:]]*$'
}

# Optional per-service fixture for objects a migration reacts to but does not create — roles
# rds-bootstrap.sh owns master-side. Applied as superuser, before anything migrates.
if [ -f "$SERVICE_DIR/src/db/test-setup.sql" ]; then
  docker exec -i "$CONTAINER" psql -U postgres -d "$DB_NAME" -v ON_ERROR_STOP=1 -q \
    < "$SERVICE_DIR/src/db/test-setup.sql"
fi

echo "── $PKG: first apply"
pnpm --filter "$PKG" db:migrate
first=$(dump)

if [ "$MODE" = "--update" ]; then
  printf '%s\n' "$first" >"$SNAPSHOT"
  echo "wrote $SNAPSHOT"
else
  [ -f "$SNAPSHOT" ] || { echo "::error::missing $SNAPSHOT — regenerate with: $0 $SERVICE_DIR --update"; exit 1; }
  if ! diff -u "$SNAPSHOT" <(printf '%s\n' "$first"); then
    echo "::error::$PKG schema does not match $SNAPSHOT. Regenerate with: $0 $SERVICE_DIR --update"
    exit 1
  fi
fi

echo "── $PKG: second apply (idempotency)"
pnpm --filter "$PKG" db:migrate
if ! diff -u <(printf '%s\n' "$first") <(dump); then
  echo "::error::$PKG migrations are not idempotent — a second apply changed the schema"
  exit 1
fi

# Files == journal == ledger. Catches a migration missing from _journal.json (so it never runs),
# a journal entry with no file, and a second apply that recorded anything.
echo "── $PKG: three-way sync"
SQL_COUNT=$(find "$SERVICE_DIR/src/db/migrations" -maxdepth 1 -name '[0-9]*.sql' | wc -l | tr -d ' ')
JOURNAL_COUNT=$(grep -c '"tag"' "$SERVICE_DIR/src/db/migrations/meta/_journal.json")
LEDGER_COUNT=$(docker exec "$CONTAINER" psql -U postgres -d "$DB_NAME" -tAc \
  'SELECT count(*) FROM drizzle.__drizzle_migrations')
echo "SQL files: $SQL_COUNT | journal entries: $JOURNAL_COUNT | ledger rows: $LEDGER_COUNT"
if [ "$SQL_COUNT" != "$JOURNAL_COUNT" ]; then
  echo "::error::$PKG has $SQL_COUNT migration files but $JOURNAL_COUNT journal entries — a file is missing from _journal.json and would never run"
  exit 1
fi
if [ "$JOURNAL_COUNT" != "$LEDGER_COUNT" ]; then
  echo "::error::$PKG applied $LEDGER_COUNT of $JOURNAL_COUNT journal entries"
  exit 1
fi

# generate must produce nothing: a schema.ts change with no migration file would otherwise reach
# a database only as drift. Compared by file listing rather than `git status`, so the result does
# not depend on what happens to be committed — and nothing here may delete a file it did not create.
echo "── $PKG: schema.ts drift"
JOURNAL="$SERVICE_DIR/src/db/migrations/meta/_journal.json"
list_migrations() { find "$SERVICE_DIR/src/db/migrations" -type f | sort; }
before=$(list_migrations)
journal_before=$(cat "$JOURNAL")
pnpm --filter "$PKG" exec drizzle-kit generate --name=drift-check
new=$(comm -13 <(printf '%s\n' "$before") <(list_migrations))
if [ -n "$new" ]; then
  echo "::error::$PKG has schema.ts changes with no migration file. Run: pnpm --filter $PKG exec drizzle-kit generate"
  printf '%s\n' "$new" | while read -r f; do echo "  would add: $f"; rm -f "$f"; done
  # generate also appends its entry to the journal; leaving that behind fails every later run.
  printf '%s' "$journal_before" >"$JOURNAL"
  exit 1
fi

# Optional per-service assertions that a schema diff cannot express — privileges, for one.
if [ -f "$SERVICE_DIR/src/db/checks.sql" ]; then
  echo "── $PKG: schema assertions"
  docker exec -i "$CONTAINER" psql -U postgres -d "$DB_NAME" -v ON_ERROR_STOP=1 -q \
    < "$SERVICE_DIR/src/db/checks.sql"
fi

echo "$PKG: applies cleanly, schema matches, idempotent, journal/ledger in sync, no drift"
