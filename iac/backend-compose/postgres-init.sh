#!/bin/sh
# Idempotent per-service role + database provisioning.
#
# Reads POSTGRES_MULTIPLE_DATABASES (comma-separated db names). For each db <name>:
#   - Creates a LOGIN role "<name>" if missing, or updates its password if present.
#   - Creates a database "<name>" owned by that role if missing.
#   - GRANTs ALL on the database to the role (idempotent in pg).
#   - Reads the role password from `${UPPERCASE_NAME}_DB_PASSWORD` (e.g. email_registry →
#     EMAIL_REGISTRY_DB_PASSWORD). Refuses to run if the var is empty.
#
# Run on every `docker compose up` by the `postgres-multidb-init` sidecar; safe to re-run any
# number of times against an already-provisioned cluster. Adding a new service is just an env
# update + `docker compose up -d` — no manual psql.
#
# Connection model: uses POSTGRES_HOST (TCP, default `localhost`) so the same script works under
# the sidecar (PGHOST=postgres) AND the legacy /docker-entrypoint-initdb.d entrypoint context
# (where postgres is reachable on localhost via the running server during initdb post-start).
# PGPASSWORD comes from POSTGRES_PASSWORD so non-trust auth works in the sidecar context.
#
# Manual fallback (only if the sidecar is disabled for some reason): exec the script in the
# postgres container, e.g. `docker exec -e POSTGRES_HOST=localhost <pg> sh /init/postgres-init.sh`.

set -eu

if [ -z "${POSTGRES_MULTIPLE_DATABASES:-}" ]; then
  echo "POSTGRES_MULTIPLE_DATABASES not set; nothing to provision"
  exit 0
fi

PGHOST="${POSTGRES_HOST:-localhost}"
PGUSER="${POSTGRES_USER:-postgres}"
export PGPASSWORD="${POSTGRES_PASSWORD:-}"

# Wait for the server to accept connections (sidecar starts after `service_healthy`, but
# pg_isready is cheap and protects against the legacy first-init path too).
i=0
until psql -h "$PGHOST" -U "$PGUSER" -d postgres -tAc "SELECT 1" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 30 ]; then
    echo "ERROR: postgres at $PGHOST not reachable after 30 attempts" >&2
    exit 1
  fi
  sleep 1
done

for db in $(echo "$POSTGRES_MULTIPLE_DATABASES" | tr ',' ' '); do
  pw_env="$(echo "$db" | tr '[:lower:]' '[:upper:]')_DB_PASSWORD"
  password=$(eval "printf %s \"\${$pw_env:-}\"")
  if [ -z "$password" ]; then
    echo "ERROR: $pw_env is unset (required to provision role $db)" >&2
    exit 1
  fi

  # Escape single quotes for SQL string literal: ' → ''.
  password_sql=$(printf %s "$password" | sed "s/'/''/g")

  echo "Provisioning role + database: $db"

  # Idempotent role create / password update. CREATE ROLE works in a DO block.
  psql -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d postgres <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$db') THEN
    CREATE ROLE "$db" LOGIN PASSWORD '$password_sql';
  ELSE
    ALTER ROLE "$db" WITH PASSWORD '$password_sql';
  END IF;
END
\$\$;
SQL

  # CREATE DATABASE can't be in a transaction / DO block, so guard with a SELECT.
  exists=$(psql -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'" \
    -h "$PGHOST" -U "$PGUSER" -d postgres)
  if [ "$exists" != "1" ]; then
    psql -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d postgres \
      -c "CREATE DATABASE \"$db\" OWNER \"$db\""
  fi

  # GRANT ALL is idempotent.
  psql -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d postgres \
    -c "GRANT ALL ON DATABASE \"$db\" TO \"$db\""

  # Group roles a service's migrations GRANT to. Created here because the
  # per-service LOGIN role has no CREATEROLE (mirrors rds-bootstrap.sh's
  # ensure_roles, so local matches staging).
  if [ "$db" = "zkmoney_api" ]; then
    psql -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d postgres <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zkmoney_reporting') THEN
    CREATE ROLE "zkmoney_reporting" NOLOGIN;
  END IF;
END
$$;
SQL
  fi
done
