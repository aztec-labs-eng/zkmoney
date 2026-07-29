#!/usr/bin/env bash
# Seed /obsidion/prod/* SSM parameters for the prod tier.
#
# Unlike seed-staging-secrets.sh there is NO copy-from-dev: prod values are
# operator-supplied (a paid mainnet RPC, deployed contract addresses), never
# mirrored off dev/testnet. Three categories:
#
#   1. GENERATE fresh (secp256k1 / Aztec Fr):
#      - common/ADMIN_SECRET_KEY                            (Aztec BN254 Fr)
#      - common/FPC_PASSWORD                                (PasswordFPC secret)
#      - account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY  (secp256k1 EOA)
#
#   2. PROMPT (operator-supplied); blank defers (leaves the key unset):
#      - common/L1_RPC_URL                          (paid mainnet RPC)
#      - common/NODE_URL                            (mainnet Aztec node RPC)
#      - account-service/OXIDE_ACCOUNT_L1_RPC_URL   (paid mainnet RPC)
#      - account-service/OXIDE_ACCOUNT_REGISTRY     (deployed Registry addr)
#      - account-service/OXIDE_ACCOUNT_FACTORY      (deployed OxideAccountFactory)
#      - account-service/OXIDE_ACCOUNT_PAYMASTER    (deployed OxidePaymaster)
#      - deploy/L1_PRIVATE_KEY                      (mainnet deployer EOA key)
#      - deploy/GOOGLE_CLIENT_ID                    (oidcKeyRegistry deploy input)
#      - deploy/OXIDE_MANIFEST_URL                  (oxide env-registry manifest URL)
#      - deploy/OXIDE_VERSION                       (oxide manifest version key)
#      - deploy/ACCOUNT_SERVICE_URL                 (claimFpc domain-owner source)
#
#   3. HARDCODE from the prod domain:
#      - email-registry/ALLOWED_PAYLINK_DOMAINS
#      - email-registry/EMAIL_REGISTRY_URL
#
# NOTHING is categorically skipped. Every parameter is skipped only if it
# already holds a non-REPLACE value — so keys seeded earlier (the bundler key,
# the admin key) are left alone as a consequence of already being set, not
# because account-service is excluded. --force overwrites (DESTRUCTIVE: rotates
# keys; orphans deployed contracts / funded EOAs).
#
# Not handled: */DATABASE_URL (written by rds-bootstrap.sh after RDS is up). The
# account-service KMS ARNs ride as plain task env vars, not secrets.
#
# Prod's service-secret module is create_parameters=false, so Terraform creates
# NO shells and never reads these values — this seeder is their sole owner.
# put-parameter --overwrite creates each param when absent (and re-seeds under
# --force), so there is no ordering requirement vs `terraform apply` and no
# secret value ever enters Terraform state.
#
# Format gotchas (same as staging):
#   - ADMIN_SECRET_KEY: Fr.fromString throws on values >= Fr.MODULUS (~2^254); a
#     naive rand-hex-32 exceeds it ~80% of the time, so we force a leading 0x00
#     byte (<= 2^248-1, deterministically below the modulus).
#   - secp256k1 keys: 0x + exactly 64 hex, via `cast wallet new --json`.
#   - all values land as SecureString (KMS-encrypted at rest).
#
# Generated values are backed up to a local 0600 file — KEEP IT (the only path
# to recover the admin Aztec address / bundler EOA if the account is lost).

set -euo pipefail

TIER=prod
FORCE=false
REGION="${AWS_REGION:-eu-west-2}"
PROFILE="${AWS_PROFILE:-}"
DOMAIN="zk.money"
SKIP_PROMPT=false

usage() {
  cat <<EOF
Usage: $0 [options]

Idempotent: re-running skips any param already set to a non-REPLACE value.
Contract-address prompts accept blank to defer (fill in after the contract
deploy, then re-run). --force rotates existing values (DESTRUCTIVE).

Options:
  --force        Overwrite existing non-REPLACE values.
  --region <r>   AWS region (default: \$AWS_REGION or eu-west-2).
  --profile <p>  AWS profile for the prod account (default: \$AWS_PROFILE).
  --domain <d>   Prod domain (default: zk.money).
  --yes          Skip the --force confirmation prompt.
  --help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=true; shift ;;
    --region) REGION="$2"; shift 2 ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --yes) SKIP_PROMPT=true; shift ;;
    --help | -h) usage; exit 0 ;;
    *) echo "::error::unknown flag: $1" >&2; usage >&2; exit 1 ;;
  esac
done

for cmd in aws cast openssl jq; do
  command -v "$cmd" >/dev/null || { echo "::error::missing command: $cmd" >&2; exit 1; }
done

paws() { aws ${PROFILE:+--profile "$PROFILE"} --region "$REGION" "$@"; }

echo "==> Pre-flight"
echo "    prod account: $(paws sts get-caller-identity --query Account --output text)"
echo "    region:       $REGION"
echo "    domain:       $DOMAIN"
echo "    force:        $FORCE"

if [ "$FORCE" = true ] && [ "$SKIP_PROMPT" != true ]; then
  echo
  echo "⚠ --force OVERWRITES existing values — rotates the admin Aztec key"
  echo "  (orphans deployed contracts) and the bundler EOA. Type 'yes':"
  read -r ack
  [ "$ack" = yes ] || { echo "aborted"; exit 1; }
fi

BACKUP_FILE="$(pwd)/prod-secrets-backup-$(date -u +%Y%m%dT%H%M%SZ).txt"
umask 077
: > "$BACKUP_FILE"
echo "    backup file:  $BACKUP_FILE (mode 0600)"
echo

BUNDLER_ADDR=""

# ── Helpers ─────────────────────────────────────────────────────────────────

_current() { paws ssm get-parameter --with-decryption --name "$1" \
  --query Parameter.Value --output text 2>/dev/null || echo ""; }

# 0 (true) when the param is already seeded and we're not forcing.
_is_set() { [ -n "$1" ] && [ "$1" != REPLACE ] && [ "$FORCE" != true ]; }

_seed() { # sub_path value desc
  paws ssm put-parameter --overwrite --name "/obsidion/$TIER/$1" \
    --type SecureString --value "$2" >/dev/null
  echo "  set:  /obsidion/$TIER/$1   ($3)"
}

gen_fr() { printf '0x00%s' "$(openssl rand -hex 31)"; }
gen_fpc() { openssl rand -base64 48 | tr -d '=+/\n' | head -c 31; }

generate() { # sub_path generator_fn desc backup_label
  local sub="$1" fn="$2" desc="$3" bkp="${4:-}"
  if _is_set "$(_current "/obsidion/$TIER/$sub")"; then
    echo "  skip (already set): /obsidion/$TIER/$sub"
    return 0
  fi
  local val
  val="$($fn)"
  _seed "$sub" "$val" "$desc"
  [ -n "$bkp" ] && echo "$bkp=$val" >> "$BACKUP_FILE"
}

prompt() { # sub_path prompt_text desc hidden(true|false)
  local sub="$1" ptext="$2" desc="$3" hidden="${4:-true}"
  if _is_set "$(_current "/obsidion/$TIER/$sub")"; then
    echo "  skip (already set): /obsidion/$TIER/$sub"
    return 0
  fi
  local val
  if [ "$hidden" = true ]; then
    read -rs -p "  $ptext (blank to defer): " val
    echo
  else
    read -r -p "  $ptext (blank to defer): " val
  fi
  [ -z "$val" ] && { echo "  deferred (left unset): /obsidion/$TIER/$sub"; return 0; }
  _seed "$sub" "$val" "$desc"
}

hardcode() { # sub_path value desc — skip if already set
  if _is_set "$(_current "/obsidion/$TIER/$1")"; then
    echo "  skip (already set): /obsidion/$TIER/$1"
    return 0
  fi
  _seed "$1" "$2" "$3"
}

# ── 1. Generate ───────────────────────────────────────────────────────────────

echo "==> Generate (fresh, if unset)"
generate "common/ADMIN_SECRET_KEY" gen_fr "Aztec BN254 Fr admin key" "ADMIN_SECRET_KEY"
generate "common/FPC_PASSWORD" gen_fpc "PasswordFPC fee secret" "FPC_PASSWORD"

bsub="account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY"
if _is_set "$(_current "/obsidion/$TIER/$bsub")"; then
  echo "  skip (already set): /obsidion/$TIER/$bsub"
else
  wj="$(cast wallet new --json)"
  pk="$(echo "$wj" | jq -r 'if type=="array" then .[0] else . end | .private_key // .privateKey')"
  BUNDLER_ADDR="$(echo "$wj" | jq -r 'if type=="array" then .[0] else . end | .address')"
  [[ "$pk" =~ ^0x[0-9a-fA-F]{64}$ ]] || { echo "::error::bad bundler key shape" >&2; exit 1; }
  _seed "$bsub" "$pk" "bundler secp256k1 EOA ($BUNDLER_ADDR)"
  {
    echo "OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY=$pk"
    echo "OXIDE_ACCOUNT_BUNDLER_ADDRESS=$BUNDLER_ADDR"
  } >> "$BACKUP_FILE"
fi

# ── 2. Prompt (operator-supplied; blank defers) ───────────────────────────────

echo
echo "==> Prompt (operator-supplied; blank defers)"
prompt "common/L1_RPC_URL" "common L1_RPC_URL (mainnet RPC)" "mainnet L1 RPC" true
prompt "account-service/OXIDE_ACCOUNT_L1_RPC_URL" "account-service OXIDE_ACCOUNT_L1_RPC_URL (mainnet RPC)" "account-service mainnet RPC" true
prompt "account-service/OXIDE_ACCOUNT_REGISTRY" "OXIDE_ACCOUNT_REGISTRY (deployed Registry 0x…)" "Registry address" false
prompt "account-service/OXIDE_ACCOUNT_FACTORY" "OXIDE_ACCOUNT_FACTORY (deployed factory 0x…)" "OxideAccountFactory address" false
prompt "account-service/OXIDE_ACCOUNT_PAYMASTER" "OXIDE_ACCOUNT_PAYMASTER (deployed paymaster 0x…)" "OxidePaymaster address" false

# deploy-contracts-prod.yml fetches all six of the following fail-closed: a
# blank here defers seeding, but the workflow is not dispatchable until every
# one is non-empty.
prompt "common/NODE_URL" "common NODE_URL (mainnet Aztec node RPC)" "mainnet Aztec node RPC" true
prompt "deploy/L1_PRIVATE_KEY" "deploy L1_PRIVATE_KEY (mainnet deployer EOA key 0x…)" "mainnet deployer EOA key" true
prompt "deploy/GOOGLE_CLIENT_ID" "deploy GOOGLE_CLIENT_ID" "oidcKeyRegistry deploy input" false
prompt "deploy/OXIDE_MANIFEST_URL" "deploy OXIDE_MANIFEST_URL (oxide manifest URL)" "oxide env-registry manifest URL" false
prompt "deploy/OXIDE_VERSION" "deploy OXIDE_VERSION (manifest version key, e.g. v5)" "oxide manifest version key" false
prompt "deploy/ACCOUNT_SERVICE_URL" "deploy ACCOUNT_SERVICE_URL (https://account.<domain>)" "claimFpc domain-owner source" false

# ── 3. Hardcode (from --domain) ───────────────────────────────────────────────

echo
echo "==> Hardcode (from --domain $DOMAIN)"
hardcode "email-registry/ALLOWED_PAYLINK_DOMAINS" "$DOMAIN" "paylink domain allowlist"
hardcode "email-registry/EMAIL_REGISTRY_URL" "https://email-registry.$DOMAIN/email" "self-reference URL"

# ── 4. Report ─────────────────────────────────────────────────────────────────

echo
echo "=============================================================="
echo "Done seeding /obsidion/$TIER/*."
echo
echo "Seeded parameters now present under /obsidion/$TIER/:"
paws ssm get-parameters-by-path --path "/obsidion/$TIER/" --recursive \
  --query 'Parameters[].Name' --output text | tr '\t' '\n' | sed 's/^/  /' || true
echo
echo "  Anything still expected-but-missing (no shells exist, so unseeded keys"
echo "  are simply absent) is caught by:  TIER=$TIER iac/scripts/validate-secrets.sh"
echo "  Exception: the deploy/* + common/NODE_URL params are enforced by"
echo "  deploy-contracts-prod.yml at dispatch (fail-closed fetch), not by that gate."
echo "  DATABASE_URLs come from rds-bootstrap.sh; contract addresses you left"
echo "  blank get seeded after the contract deploy (re-run this script)."

if [ -n "$BUNDLER_ADDR" ]; then
  echo
  echo "Fund + allowlist the new bundler EOA before enabling the bundler:"
  echo "  $BUNDLER_ADDR"
fi

if [ -s "$BACKUP_FILE" ]; then
  echo
  echo "Backup of generated values: $BACKUP_FILE (mode 0600)"
  echo "  Move it offline immediately, then delete: rm -P (macOS) / shred -u (Linux)."
fi
