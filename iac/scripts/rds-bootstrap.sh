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
#   AWS_REGION             — e.g. us-east-1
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
#     4. Patch the service's Secrets Manager runtime bundle to include
#        DATABASE_URL (preserving any other keys already in the bundle)
#
# Idempotent: safe to re-run. New services are added by editing the SERVICES list.

set -euo pipefail

: "${TIER:?TIER is required (dev|staging|prod)}"
: "${AWS_REGION:?AWS_REGION is required}"
: "${RDS_MASTER_SECRET_ARN:?RDS_MASTER_SECRET_ARN is required}"
: "${RDS_ENDPOINT:?RDS_ENDPOINT is required}"
: "${RDS_PORT:=5432}"

# Service list. dashed slug = how it appears in Secrets Manager paths and as
# the runtime secret service name; underscored = Postgres role/database name
# (Postgres convention, also matches what postgres-init.sh used in compose).
#
# TODO(sender-discovery): confirm whether this service is staying. It was
# left out of staging IaC because its long-term fate is unresolved — this is
# NOT a "wire it in later" item, it's a "decide if it survives" item. See
# dossier 15-iac-review.md #10 and the matching TODO in
# iac/envs/staging/main.tf. If the decision is "keep", add
# "sender-discovery:sender_discovery" here so the bootstrap creates its
# DB/role and patches DATABASE_URL into its runtime secret bundle.
SERVICES=(
  "ens-gateway:ens_gateway"
  "email-registry:email_registry"
  "bridge-relayer:bridge_relayer"
)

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

# Merge DATABASE_URL into a service's runtime Secrets Manager bundle.
# - Reads existing JSON (defaulting to {} if SecretString is empty)
# - Patches DATABASE_URL
# - Writes back via put-secret-value
patch_runtime_secret_database_url() {
  local service_dashed="$1"
  local database_url="$2"
  local secret_id="zk_money/${TIER}/${service_dashed}/runtime"

  log "patching ${secret_id} with DATABASE_URL"

  current=$(aws secretsmanager get-secret-value \
    --region "$AWS_REGION" \
    --secret-id "$secret_id" \
    --query SecretString --output text 2>/dev/null || echo "{}")
  # Empty / placeholder secrets sometimes come back as "" — treat as {}.
  [ -z "$current" ] && current="{}"

  patched=$(echo "$current" | jq --arg url "$database_url" '. + {DATABASE_URL: $url}')

  aws secretsmanager put-secret-value \
    --region "$AWS_REGION" \
    --secret-id "$secret_id" \
    --secret-string "$patched" >/dev/null
}

for entry in "${SERVICES[@]}"; do
  service_dashed="${entry%%:*}"
  pg_name="${entry##*:}"

  ensure_database "$pg_name"

  if role_exists "$pg_name"; then
    log "role ${pg_name} already exists; password unchanged"
    new_pass=""
  else
    new_pass=$(openssl rand -hex 32)
    log "creating role ${pg_name}"
    psql_master -c "CREATE ROLE \"${pg_name}\" LOGIN PASSWORD '${new_pass}'"
  fi

  grant_role_on_database "$pg_name" "$pg_name"

  if [ -n "$new_pass" ]; then
    db_url="postgresql://${pg_name}:${new_pass}@${RDS_ENDPOINT}:${RDS_PORT}/${pg_name}?sslmode=require"
    patch_runtime_secret_database_url "$service_dashed" "$db_url"
  fi
done

log "done"
