#!/usr/bin/env bash
# rds-bootstrap.sh — one-shot, idempotent provisioner for per-service Postgres
# DBs and roles.
#
# Run on the bastion via SSM:
#   aws ssm start-session --target <bastion-instance-id>
#   cd /tmp && curl -O https://.../rds-bootstrap.sh && bash rds-bootstrap.sh
#
# Or `aws ssm send-command --document-name AWS-RunShellScript ...` from CI.
#
# Inputs (env vars):
#   TIER                   — dev | staging | prod
#   AWS_REGION             — e.g. eu-west-2
#   RDS_MASTER_SECRET_ARN  — ARN of the RDS-managed master credentials secret
#                            (output `rds_master_secret_arn` from staging root)
#   RDS_ENDPOINT           — RDS hostname (output `rds_endpoint`)
#   RDS_PORT               — usually 5432 (output `rds_port`)
#
# What it does:
#   For each service in SERVICES:
#     1. Ensure database <service_underscored> exists
#     2. Ensure role <service_underscored> exists with a generated password
#        (only generated on first run; existing role keeps its password)
#     3. GRANT CONNECT, full schema privileges on the database to the role
#     4. Write DATABASE_URL as its own SecureString parameter at
#        /obsidion/<tier>/<service>/DATABASE_URL (per-key model — no JSON
#        patching).
#
# Note: RDS_MASTER_SECRET_ARN is intentionally a Secrets Manager ARN — RDS
# only writes its master credentials to Secrets Manager, so that read stays
# on Secrets Manager. App secrets (per-key SecureString parameters) live
# in SSM Parameter Store.
#
# Idempotent: safe to re-run. New services are added by editing the SERVICES list.

set -euo pipefail

: "${TIER:?TIER is required (dev|staging|prod)}"
: "${AWS_REGION:?AWS_REGION is required}"
: "${RDS_MASTER_SECRET_ARN:?RDS_MASTER_SECRET_ARN is required}"
: "${RDS_ENDPOINT:?RDS_ENDPOINT is required}"
: "${RDS_PORT:=5432}"

case "$TIER" in dev|staging|prod|playground) ;; *) echo "Invalid database environment" >&2; exit 1 ;; esac
[ "$TIER" != playground ] || : "${TARGET_DEPLOYMENT:?Playground requires a deployment}"
if [ -n "${TARGET_DEPLOYMENT:-}" ]; then
  [[ "$TIER" = playground && "$TARGET_DEPLOYMENT" =~ ^[a-z]([a-z0-9-]{0,6}[a-z0-9])?$ ]] || { echo "Invalid database deployment" >&2; exit 1; }
  expected_prefix="/obsidion/plyg/deployments/${TARGET_DEPLOYMENT}"
else
  expected_prefix="/obsidion/${TIER}"
fi
[ "${TARGET_SSM_PREFIX:-${expected_prefix}}" = "${expected_prefix}" ] || { echo "Database and secret namespaces disagree" >&2; exit 1; }
TARGET_SSM_PREFIX="${expected_prefix}"

# dashed slug = Secrets Manager path / runtime service name; underscored = Postgres role/db.
SERVICES=(
  "account-service:account_service"
  "zkmoney-api:zkmoney_api"
)

[ "$TIER" != playground ] || SERVICES=("account-service:account_service")

log() { echo "[bootstrap] $*" >&2; }

# Fetch master credentials.
master=$(aws secretsmanager get-secret-value \
  --region "$AWS_REGION" \
  --secret-id "$RDS_MASTER_SECRET_ARN" \
  --query SecretString --output text)
MASTER_USER=$(echo "$master" | jq -r '.username')
MASTER_PASS=$(echo "$master" | jq -r '.password')

# Connection string for psql, using the URI form so we don't have to deal with
# pgpass files. The master DB name is `postgres` by convention.
master_uri="postgresql://${MASTER_USER}:${MASTER_PASS}@${RDS_ENDPOINT}:${RDS_PORT}/postgres?sslmode=require"

psql_master() {
  PGPASSWORD="$MASTER_PASS" psql "$master_uri" -v ON_ERROR_STOP=1 "$@"
}

# Used by per-service idempotent role/grant blocks.
ensure_database() {
  local db="$1"
  if psql_master -tAc "SELECT 1 FROM pg_database WHERE datname='${db}'" | grep -q 1; then
    log "database ${db} already exists"
  else
    log "creating database ${db}"
    psql_master -c "CREATE DATABASE \"${db}\""
  fi
}

role_exists() {
  local role="$1"
  psql_master -tAc "SELECT 1 FROM pg_roles WHERE rolname='${role}'" | grep -q 1
}

grant_role_on_database() {
  local role="$1"
  local db="$2"
  log "granting role ${role} on database ${db}"
  psql_master -c "GRANT CONNECT ON DATABASE \"${db}\" TO \"${role}\""
  # Schema-level grants must run inside the target DB.
  PGPASSWORD="$MASTER_PASS" psql \
    "postgresql://${MASTER_USER}:${MASTER_PASS}@${RDS_ENDPOINT}:${RDS_PORT}/${db}?sslmode=require" \
    -v ON_ERROR_STOP=1 -c "GRANT ALL ON SCHEMA public TO \"${role}\""
}

# Create the extensions a service's migrations need, AS MASTER. The per-service
# LOGIN role deliberately lacks CREATE-on-database, so it can't create
# extensions itself (a migration doing `CREATE EXTENSION` hits 42501 permission
# denied). Pre-creating here is idempotent, and once the extension exists the
# migration's own `IF NOT EXISTS` short-circuits before the privilege check.
# Runs unconditionally (not gated on a fresh password), so a re-run on an
# already-bootstrapped DB still backfills a missing extension.
ensure_extensions() {
  local db="$1"
  local exts=""
  case "$db" in
    # No current service needs a pre-created extension (all migrations are
    # plain DDL). Add a case here if a future migration does CREATE
    # EXTENSION — the per-service LOGIN role can't.
    *) exts="" ;;
  esac
  for ext in $exts; do
    log "ensuring extension ${ext} in ${db}"
    PGPASSWORD="$MASTER_PASS" psql \
      "postgresql://${MASTER_USER}:${MASTER_PASS}@${RDS_ENDPOINT}:${RDS_PORT}/${db}?sslmode=require" \
      -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS \"${ext}\""
  done
}

# Create the group roles a service's migrations GRANT to, AS MASTER. Same
# constraint as ensure_extensions: the per-service LOGIN role has no CREATEROLE,
# so a migration doing `CREATE ROLE` hits 42501. Pre-creating here lets the
# migration's pg_roles guard short-circuit before the privilege check.
ensure_roles() {
  local db="$1"
  local roles=""
  case "$db" in
    # zkmoney-api's 004 migration grants SELECT on the k-anonymous paylink views
    # to this group; analysts get read access by being GRANTed into it.
    zkmoney_api|plyg_*_zkmoney_api) roles="zkmoney_reporting" ;;
    *) roles="" ;;
  esac
  for role in $roles; do
    log "ensuring group role ${role}"
    psql_master -c "DO \$\$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN
        CREATE ROLE \"${role}\" NOLOGIN;
      END IF;
    END \$\$"
  done
}

# Write DATABASE_URL as its own SecureString parameter under the service's
# path. Per-key model: one parameter per env var, no JSON blob to patch.
put_database_url_parameter() {
  local service_dashed="$1"
  local database_url="$2"
  local parameter_name="${TARGET_SSM_PREFIX:-/obsidion/${TIER}}/${service_dashed}/DATABASE_URL"
  local overwrite_flag=--overwrite
  [ "$TIER" != playground ] || overwrite_flag=--no-overwrite

  log "writing ${parameter_name}"

  aws ssm put-parameter \
    --region "$AWS_REGION" \
    --name "$parameter_name" \
    --type SecureString \
    --value "$database_url" \
    "$overwrite_flag" >/dev/null
}

playground_database_password() {
  local name="${TARGET_SSM_PREFIX}/$1/DATABASE_URL" existing err
  err=$(mktemp)
  if existing=$(aws ssm get-parameter --region "$AWS_REGION" --name "$name" \
    --with-decryption --query Parameter.Value --output text 2>"$err"); then
    new_pass="${existing#postgresql://${pg_name}:}"
    new_pass="${new_pass%%@*}"
    [[ "$new_pass" =~ ^[0-9a-f]{64}$ ]] && \
      [ "$existing" = "postgresql://${pg_name}:${new_pass}@${RDS_ENDPOINT}:${RDS_PORT}/${pg_name}?sslmode=no-verify" ] || \
      { rm -f "$err"; log "unexpected DATABASE_URL for ${pg_name}"; exit 1; }
  elif grep -q ParameterNotFound "$err"; then
    if role_exists "$pg_name"; then
      rm -f "$err"
      log "${pg_name} exists without DATABASE_URL; restore its SSM credential before retrying"
      exit 1
    fi
    new_pass=$(openssl rand -hex 32)
    put_database_url_parameter "$1" \
      "postgresql://${pg_name}:${new_pass}@${RDS_ENDPOINT}:${RDS_PORT}/${pg_name}?sslmode=no-verify"
  else
    rm -f "$err"
    log "cannot read DATABASE_URL for ${pg_name}"
    exit 1
  fi
  rm -f "$err"
}

for entry in "${SERVICES[@]}"; do
  service_dashed="${entry%%:*}"
  pg_name="${entry##*:}"

  if [ -n "${TARGET_DEPLOYMENT:-}" ]; then
    pg_name="plyg_${TARGET_DEPLOYMENT//-/_}_${pg_name}"
  fi
  ensure_database "$pg_name"
  if [ -n "${TARGET_DEPLOYMENT:-}" ]; then
    psql_master -c "REVOKE CONNECT ON DATABASE \"${pg_name}\" FROM PUBLIC"
  fi

  if [ "$TIER" = playground ]; then
    playground_database_password "$service_dashed"
    if ! role_exists "$pg_name"; then
      log "creating role ${pg_name}"
      psql_master -c "CREATE ROLE \"${pg_name}\" LOGIN PASSWORD '${new_pass}'"
    fi
    new_pass=""
  elif role_exists "$pg_name"; then
    log "role ${pg_name} already exists; password unchanged"
    new_pass=""
  else
    new_pass=$(openssl rand -hex 32)
    log "creating role ${pg_name}"
    psql_master -c "CREATE ROLE \"${pg_name}\" LOGIN PASSWORD '${new_pass}'"
  fi

  grant_role_on_database "$pg_name" "$pg_name"
  ensure_extensions "$pg_name"
  ensure_roles "$pg_name"

  if [ "$service_dashed" = zkmoney-api ] && [ "$TIER" != playground ]; then
    sender_pass=""
    if role_exists push_sender; then
      log "role push_sender already exists; password unchanged"
    else
      sender_pass=$(openssl rand -hex 32)
      psql_master -c "CREATE ROLE \"push_sender\" LOGIN PASSWORD '${sender_pass}'"
    fi
    # Migrations own table grants; this login cannot create schema objects.
    psql_master -c "GRANT CONNECT ON DATABASE \"${pg_name}\" TO \"push_sender\""
    PGPASSWORD="$MASTER_PASS" psql \
      "postgresql://${MASTER_USER}:${MASTER_PASS}@${RDS_ENDPOINT}:${RDS_PORT}/${pg_name}?sslmode=require" \
      -v ON_ERROR_STOP=1 -c "GRANT USAGE ON SCHEMA public TO \"push_sender\""
    if [ -n "$sender_pass" ]; then
      put_database_url_parameter push-sender \
        "postgresql://push_sender:${sender_pass}@${RDS_ENDPOINT}:${RDS_PORT}/${pg_name}?sslmode=no-verify"
    fi
  fi

  if [ -n "$new_pass" ]; then
    # no-verify (not require): node-postgres' pg-connection-string maps
    # sslmode=require → verify-full, which rejects RDS's Amazon-CA cert
    # (SELF_SIGNED_CERT_IN_CHAIN). no-verify = encrypt without verifying,
    # which is what we want on a private-subnet DB. (libpq/psql above uses
    # require, where require already means encrypt-without-verify.)
    db_url="postgresql://${pg_name}:${new_pass}@${RDS_ENDPOINT}:${RDS_PORT}/${pg_name}?sslmode=no-verify"
    put_database_url_parameter "$service_dashed" "$db_url"
  fi
done

log "done"
