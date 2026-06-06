#!/usr/bin/env bash
# Seed /obsidion/staging/* SSM parameters for the staging tier.
#
# Three categories of work:
#
#   1. GENERATE fresh values for keys that must NOT be shared with dev:
#      - ADMIN_SECRET_KEY      (Aztec BN254 Fr; the init nullifier would
#                              collide if shared)
#      - L1_PRIVATE_KEY        (secp256k1; separate gas wallet)
#      - DEPLOYER_PRIVATE_KEY  (secp256k1; separate Sepolia ENS owner)
#      - FPC_PASSWORD          (PasswordFPC fee secret; per-tier — gates
#                              fee payment on this tier's own PasswordFPC)
#      - RELAYER_CLIENT_SECRET (X-Obsidion-Client edge token; per-tier —
#                              sharing dev's value would let dev app builds
#                              through staging's relayer CloudFront gate.
#                              NOTE: terraform bakes this into the
#                              relayer_auth CF function at apply time — run
#                              `terraform apply` in iac/envs/staging after
#                              seeding/rotating it)
#
#   2. COPY from /obsidion/dev/* for values that are safe to share on
#      testnet (per the secret-sharing audit):
#      - common/L1_RPC_URL
#      - deploy/GOOGLE_CLIENT_ID
#      - bridge-relayer/AZTEC_NODE_URL
#      - ens-gateway/ROLLUP_ID
#
#   3. HARDCODE per-tier strings that mechanically derive from the
#      staging domain + tier role:
#      - email-registry/ALLOWED_PAYLINK_DOMAINS
#      - email-registry/EMAIL_REGISTRY_URL
#      - ens-gateway/APP_ATTEST_ENABLED  ('true')
#      - ens-gateway/IS_TEST_MODE        ('false' — MUST differ from dev's 'true')
#
# Not handled by this script (intentionally):
#   - DATABASE_URLs: written by iac/scripts/rds-bootstrap.sh after RDS comes up.
#   - RESOLVER_ADDRESS: written by .github/workflows/deploy-ens-staging.yml
#                       after the OffchainResolver deploy.
#   - MAILGUN_* (operator decision): pass --copy-mailgun-from-dev to mirror
#                                    dev's values, or set them manually with
#                                    the put_helper hinted at the end.
#
# Key-format gotchas this script gets right:
#
#   - ADMIN_SECRET_KEY parses via Fr.fromString and throws on values ≥
#     Fr.MODULUS (~2^254). A naive `openssl rand -hex 32` exceeds the
#     modulus ~80% of the time. We force a leading 0x00 byte so the
#     value is at most 2^248-1, well below the modulus, deterministically.
#
#   - secp256k1 keys must be 0x-prefixed, exactly 64 hex chars after the
#     0x. cast wallet new --json produces this shape directly.
#
#   - All values land in SSM as SecureString (KMS-encrypted at rest).
#
# Backup: every freshly generated value is written to a local file with
# mode 0600 alongside its derived address (for secp256k1) or its purpose
# (for the Aztec Fr key). KEEP THAT FILE — if the staging account is
# ever lost, this is your only path to recreate the admin Aztec address
# or recover funds at the L1 EOAs without re-deploying contracts.

set -euo pipefail

# ── Args ──────────────────────────────────────────────────────────────────────

FORCE=false
REGION="${AWS_REGION:-eu-west-2}"
DEV_PROFILE="${DEV_AWS_PROFILE:-}"
STAGING_PROFILE="${STAGING_AWS_PROFILE:-}"
DOMAIN="staging.zk.money"
COPY_MAILGUN_FROM_DEV=false
MAILGUN_DUMMIES=false
SKIP_PROMPT=false

usage() {
  cat <<EOF
Usage: $0 [options]

Idempotent by default. Re-running skips any param that already has a
non-REPLACE value. Pass --force to rotate (DESTRUCTIVE — invalidates
funded EOAs and any deployed contracts derived from the admin key).

Options:
  --force                      Overwrite existing non-REPLACE values.
  --region <region>            AWS region (default: \$AWS_REGION or eu-west-2).
  --dev-profile <profile>      AWS profile for reading /obsidion/dev/* (default: \$DEV_AWS_PROFILE).
  --staging-profile <profile>  AWS profile for writing /obsidion/staging/* (default: \$STAGING_AWS_PROFILE).
  --domain <domain>            Staging domain (default: staging.zk.money).
  --copy-mailgun-from-dev      Also copy Mailgun creds from dev. Off by default — staging may want its
                               own sending domain (mg.<domain>) for prod rehearsal hygiene.
  --mailgun-dummies            Seed obvious placeholder values for the Mailgun keys instead. Keeps the
                               validate-staging-secrets gate green; email delivery fails until an
                               operator sets real creds. Mutually exclusive with --copy-mailgun-from-dev.
  --yes                        Skip the "are you sure?" prompt before --force runs.
  --help                       This help.

Environment variables (alternative to flags):
  AWS_REGION, DEV_AWS_PROFILE, STAGING_AWS_PROFILE.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --force)                  FORCE=true; shift ;;
    --region)                 REGION="$2"; shift 2 ;;
    --dev-profile)            DEV_PROFILE="$2"; shift 2 ;;
    --staging-profile)        STAGING_PROFILE="$2"; shift 2 ;;
    --domain)                 DOMAIN="$2"; shift 2 ;;
    --copy-mailgun-from-dev)  COPY_MAILGUN_FROM_DEV=true; shift ;;
    --mailgun-dummies)        MAILGUN_DUMMIES=true; shift ;;
    --yes)                    SKIP_PROMPT=true; shift ;;
    --help|-h)                usage; exit 0 ;;
    *) echo "::error::unknown flag: $1" >&2; usage >&2; exit 1 ;;
  esac
done

# ── Pre-flight ────────────────────────────────────────────────────────────────

if [ "$MAILGUN_DUMMIES" = "true" ] && [ "$COPY_MAILGUN_FROM_DEV" = "true" ]; then
  echo "::error::--mailgun-dummies and --copy-mailgun-from-dev are mutually exclusive" >&2
  exit 1
fi

for cmd in aws cast openssl jq; do
  command -v "$cmd" >/dev/null || { echo "::error::missing command: $cmd" >&2; exit 1; }
done

dev_aws()     { aws ${DEV_PROFILE:+--profile "$DEV_PROFILE"} --region "$REGION" "$@"; }
staging_aws() { aws ${STAGING_PROFILE:+--profile "$STAGING_PROFILE"} --region "$REGION" "$@"; }

echo "==> Pre-flight"
DEV_ACCT=$(dev_aws sts get-caller-identity --query Account --output text)
STAGING_ACCT=$(staging_aws sts get-caller-identity --query Account --output text)
echo "    dev account:     $DEV_ACCT"
echo "    staging account: $STAGING_ACCT"
echo "    region:          $REGION"
echo "    domain:          $DOMAIN"
echo "    force-overwrite: $FORCE"

if [ "$DEV_ACCT" = "$STAGING_ACCT" ]; then
  echo "    same AWS account for both tiers — fine on testnet."
else
  echo "    cross-account run."
fi

if [ "$FORCE" = "true" ] && [ "$SKIP_PROMPT" != "true" ]; then
  echo
  echo "⚠ --force will OVERWRITE existing non-REPLACE values. This rotates"
  echo "  the admin Aztec key (any deployed contracts referencing the prior"
  echo "  admin address become orphaned), the L1 EOAs (funded ETH stays at"
  echo "  the old address), and the ens-gateway flags. Type 'yes' to continue:"
  read -r ack
  [ "$ack" = "yes" ] || { echo "aborted"; exit 1; }
fi

# Backup file for freshly generated values. Mode 0600. Filename includes
# a timestamp so re-runs don't clobber prior outputs.
BACKUP_DIR="$(pwd)"
BACKUP_FILE="$BACKUP_DIR/staging-secrets-backup-$(date -u +%Y%m%dT%H%M%SZ).txt"
umask 077
: > "$BACKUP_FILE"
echo "    backup file:     $BACKUP_FILE  (mode 0600)"

# Track addresses to print at the end for funding instructions.
DEPLOYER_ADDR=""
L1_ADDR=""

echo

# ── Helpers ───────────────────────────────────────────────────────────────────

# Write a value into /obsidion/staging/<path>, respecting --force.
# Args: <ssm path under /obsidion/staging/> <value> <human description>
seed_param() {
  local sub_path="$1" value="$2" desc="$3"
  local full="/obsidion/staging/$sub_path"

  local current=""
  if current=$(staging_aws ssm get-parameter --with-decryption \
                 --name "$full" --query Parameter.Value --output text 2>/dev/null); then
    : # got existing value
  else
    current=""
  fi

  if [ -n "$current" ] && [ "$current" != "REPLACE" ]; then
    if [ "$FORCE" = "true" ]; then
      echo "  ⚠  overwriting (--force): $full"
    else
      echo "  ⏭  skipping (already set): $full"
      return 0
    fi
  fi

  staging_aws ssm put-parameter --overwrite \
    --name "$full" \
    --type SecureString \
    --value "$value" >/dev/null
  echo "  ✓  $full   ← $desc"
}

# Copy a value from /obsidion/dev/<path> into /obsidion/staging/<path>.
copy_from_dev() {
  local sub_path="$1" desc="$2"
  local dev_path="/obsidion/dev/$sub_path"
  local v
  if ! v=$(dev_aws ssm get-parameter --with-decryption \
             --name "$dev_path" --query Parameter.Value --output text 2>/dev/null); then
    echo "  ⚠  dev path missing: $dev_path  — staging param left at REPLACE"
    return 0
  fi
  if [ -z "$v" ] || [ "$v" = "REPLACE" ]; then
    echo "  ⚠  dev path empty/REPLACE: $dev_path  — staging param left at REPLACE"
    return 0
  fi
  seed_param "$sub_path" "$v" "$desc (copied from dev)"
}

# Generate an Aztec BN254 Fr scalar that's guaranteed < Fr.MODULUS by
# forcing the leading byte to 0x00. The result is 32 bytes total (0x00
# + 31 random bytes = 64 hex chars after the 0x prefix).
gen_aztec_fr() {
  printf '0x00%s' "$(openssl rand -hex 31)"
}

# Generate a secp256k1 EOA via foundry's cast. Output: {"address":"0x...","privateKey":"0x..."}.
gen_secp_json() {
  cast wallet new --json
}

# ── 1. Aztec keys (BN254 Fr) ──────────────────────────────────────────────────

echo "==> /common/ — Aztec admin key (fresh; NEVER share with dev)"
admin_path="common/ADMIN_SECRET_KEY"
full_admin_path="/obsidion/staging/$admin_path"
admin_current=""
if admin_current=$(staging_aws ssm get-parameter --with-decryption \
                     --name "$full_admin_path" --query Parameter.Value --output text 2>/dev/null); then :; fi

if [ -z "$admin_current" ] || [ "$admin_current" = "REPLACE" ] || [ "$FORCE" = "true" ]; then
  admin_key=$(gen_aztec_fr)
  # Sanity-check: must be 0x-prefixed + 64 hex chars after = 66 chars total.
  if ! [[ "$admin_key" =~ ^0x[0-9a-f]{64}$ ]]; then
    echo "::error::generated admin key has unexpected shape: $admin_key" >&2
    exit 1
  fi
  seed_param "$admin_path" "$admin_key" "Aztec BN254 Fr (0x00-padded for < modulus)"
  echo "ADMIN_SECRET_KEY=$admin_key" >> "$BACKUP_FILE"
else
  echo "  ⏭  skipping (already set): $full_admin_path"
fi

echo
echo "==> /common/ — PasswordFPC fee secret (fresh; per-tier)"
fpc_path="common/FPC_PASSWORD"
full_fpc_path="/obsidion/staging/$fpc_path"
fpc_current=""
if fpc_current=$(staging_aws ssm get-parameter --with-decryption \
                   --name "$full_fpc_path" --query Parameter.Value --output text 2>/dev/null); then :; fi

if [ -z "$fpc_current" ] || [ "$fpc_current" = "REPLACE" ] || [ "$FORCE" = "true" ]; then
  # Spec (assertFpcPassword + the SSM shell description): high-entropy
  # CSPRNG, ≤31 printable-ASCII chars. 48 random bytes → 64 base64 chars,
  # strip '=+/' (could shrink the string, hence over-generating), cut to
  # exactly 31. Alphanumeric-only result ≈ 184 bits of entropy.
  fpc_password=$(openssl rand -base64 48 | tr -d '=+/\n' | head -c 31)
  if ! [[ "$fpc_password" =~ ^[A-Za-z0-9]{31}$ ]]; then
    echo "::error::generated FPC_PASSWORD has unexpected shape" >&2
    exit 1
  fi
  seed_param "$fpc_path" "$fpc_password" "PasswordFPC fee secret (31-char alnum CSPRNG)"
  echo "FPC_PASSWORD=$fpc_password" >> "$BACKUP_FILE"
else
  echo "  ⏭  skipping (already set): $full_fpc_path"
fi

echo
echo "==> /bridge-relayer/ — relayer edge token (fresh; per-tier)"
relayer_secret_path="bridge-relayer/RELAYER_CLIENT_SECRET"
full_relayer_secret_path="/obsidion/staging/$relayer_secret_path"
relayer_secret_current=""
if relayer_secret_current=$(staging_aws ssm get-parameter --with-decryption \
                   --name "$full_relayer_secret_path" --query Parameter.Value --output text 2>/dev/null); then :; fi

if [ -z "$relayer_secret_current" ] || [ "$relayer_secret_current" = "REPLACE" ] || [ "$FORCE" = "true" ]; then
  # X-Obsidion-Client shared token, enforced by the relayer_auth CloudFront
  # Function (iac/envs/staging/main.tf). Ships inside the mobile bundle —
  # abuse filtering, not auth — but per-tier so dev builds can't cross tiers.
  relayer_secret=$(openssl rand -base64 24 | tr -d '=+/\n')
  seed_param "$relayer_secret_path" "$relayer_secret" "Relayer X-Obsidion-Client edge token"
  echo "RELAYER_CLIENT_SECRET=$relayer_secret" >> "$BACKUP_FILE"
  echo "  ⚠  terraform bakes this into the relayer_auth CF function —"
  echo "     run \`terraform apply\` in iac/envs/staging to take effect at the edge."
else
  echo "  ⏭  skipping (already set): $full_relayer_secret_path"
fi

# ── 2. secp256k1 EOAs ─────────────────────────────────────────────────────────

echo
echo "==> /deploy/ — L1 EOAs (fresh; separate gas wallets per tier)"

for k in L1_PRIVATE_KEY DEPLOYER_PRIVATE_KEY; do
  full_path="/obsidion/staging/deploy/$k"
  current=""
  if current=$(staging_aws ssm get-parameter --with-decryption \
                 --name "$full_path" --query Parameter.Value --output text 2>/dev/null); then :; fi

  if [ -z "$current" ] || [ "$current" = "REPLACE" ] || [ "$FORCE" = "true" ]; then
    wallet_json=$(gen_secp_json)
    # `cast wallet new --json` returns [{"address":"0x..","private_key":"0x.."}].
    # Walk both shapes for safety across foundry versions.
    pk=$(echo "$wallet_json" | jq -r 'if type=="array" then .[0] else . end | .private_key // .privateKey')
    addr=$(echo "$wallet_json" | jq -r 'if type=="array" then .[0] else . end | .address')
    if ! [[ "$pk" =~ ^0x[0-9a-fA-F]{64}$ ]]; then
      echo "::error::generated $k has unexpected shape: $pk" >&2
      exit 1
    fi
    if ! [[ "$addr" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
      echo "::error::derived address for $k has unexpected shape: $addr" >&2
      exit 1
    fi
    seed_param "deploy/$k" "$pk" "secp256k1 EOA (address $addr)"
    {
      echo "$k=$pk"
      echo "${k}_ADDRESS=$addr"
    } >> "$BACKUP_FILE"
    case "$k" in
      L1_PRIVATE_KEY)       L1_ADDR="$addr" ;;
      DEPLOYER_PRIVATE_KEY) DEPLOYER_ADDR="$addr" ;;
    esac
  else
    echo "  ⏭  skipping (already set): $full_path"
  fi
done

# ── 3. Shared values copied from dev ──────────────────────────────────────────

echo
echo "==> Copying shared values from /obsidion/dev/"

copy_from_dev "common/L1_RPC_URL"                    "L1 RPC endpoint"
copy_from_dev "deploy/GOOGLE_CLIENT_ID"              "Google OAuth client ID (add staging origins in console)"
copy_from_dev "bridge-relayer/AZTEC_NODE_URL"        "Aztec testnet node URL"
# Oxide TEE signer config — same enclave for dev + staging (singleton per testnet).
copy_from_dev "bridge-relayer/TEE_BACKEND"           "Oxide TEE signer backend (local|remote)"
copy_from_dev "bridge-relayer/TEE_ENCLAVE_HTTP_URL"  "Oxide TEE enclave HTTP endpoint"
copy_from_dev "ens-gateway/ROLLUP_ID"                "L2 rollup ID"

# ── 3b. ens-gateway L1_WS_URL (copy from dev; never force-rotated) ───────────
# Optional websocket endpoint for Transfer-event deposit detection (#321).
# Dev's value was hand-created in SSM (it predates this script knowing the
# key). NOT rotated on --force: an operator may have pointed staging at its
# own provider/app — rotating keys is no reason to clobber an endpoint.
# Fallbacks if dev is missing it: derive from an Alchemy L1_RPC_URL (the wss
# endpoint is the https endpoint with the scheme swapped), else warn. Never
# leave this at REPLACE ("REPLACE" is truthy and breaks the gateway's ws
# transport — see envs/staging/main.tf).

ws_path="ens-gateway/L1_WS_URL"
ws_current=""
if ws_current=$(staging_aws ssm get-parameter --with-decryption \
                  --name "/obsidion/staging/$ws_path" --query Parameter.Value --output text 2>/dev/null); then :; fi

if [ -n "$ws_current" ] && [ "$ws_current" != "REPLACE" ]; then
  echo "  ⏭  keeping operator-set value (not rotated even with --force): /obsidion/staging/$ws_path"
elif dev_ws=$(dev_aws ssm get-parameter --with-decryption \
                --name "/obsidion/dev/$ws_path" --query Parameter.Value --output text 2>/dev/null) \
     && [ -n "$dev_ws" ] && [ "$dev_ws" != "REPLACE" ]; then
  seed_param "$ws_path" "$dev_ws" "L1 websocket RPC (copied from dev)"
else
  rpc_for_ws=$(staging_aws ssm get-parameter --with-decryption \
                 --name "/obsidion/staging/common/L1_RPC_URL" --query Parameter.Value --output text 2>/dev/null || true)
  if [[ "$rpc_for_ws" == https://*.alchemy.com/* ]]; then
    seed_param "$ws_path" "wss://${rpc_for_ws#https://}" "L1 websocket RPC (derived from Alchemy L1_RPC_URL)"
  else
    echo "  ⚠  no dev value and L1_RPC_URL is not an Alchemy https URL — cannot derive."
    echo "     Set /obsidion/staging/$ws_path manually (or DELETE the param to use"
    echo "     the HTTP-poll fallback; do not leave it at REPLACE)."
  fi
fi

# ── 4. Per-tier hardcoded strings ─────────────────────────────────────────────

echo
echo "==> Per-tier hardcoded values"

seed_param "common/ADDRESS_REGISTRY_URL"            "https://addresses.$DOMAIN/addresses/latest.json" "address-registry URL"
seed_param "email-registry/ALLOWED_PAYLINK_DOMAINS" "$DOMAIN"                              "paylink domain allowlist"
seed_param "email-registry/EMAIL_REGISTRY_URL"      "https://email-registry.$DOMAIN/email" "self-reference URL"
seed_param "ens-gateway/APP_ATTEST_ENABLED"         "true"                                  "production-equivalent attest checks"
seed_param "ens-gateway/IS_TEST_MODE"               "false"                                 "staging MUST be false; dev is true"

# ── 5. Mailgun (operator decision) ────────────────────────────────────────────

echo
if [ "$MAILGUN_DUMMIES" = "true" ]; then
  echo "==> /mailgun-deliver/ — seeding DUMMY placeholders"
  # Deliberate dummies: they pass validate-staging-secrets (not "REPLACE")
  # so the deploy gate stays green, but email delivery will fail until an
  # operator replaces them with real Mailgun creds (see the staging_put
  # hint below or re-run with --copy-mailgun-from-dev).
  seed_param "mailgun-deliver/MAILGUN_API_KEY" "dummy-not-a-real-key"            "Mailgun API key (DUMMY — email send disabled)"
  seed_param "mailgun-deliver/MAILGUN_DOMAIN"  "dummy.invalid"                   "Mailgun domain (DUMMY — email send disabled)"
  seed_param "mailgun-deliver/MAILGUN_FROM"    "Obsidion <noreply@dummy.invalid>" "Mailgun From header (DUMMY)"
elif [ "$COPY_MAILGUN_FROM_DEV" = "true" ]; then
  echo "==> /mailgun-deliver/ — copying from dev's /compose/ bundle"
  # In dev these live under /compose/ (env-materialized for the sync send-paylink path);
  # in staging they're a separate per-service bundle for the consumer Lambda.
  for k in MAILGUN_API_KEY MAILGUN_DOMAIN MAILGUN_FROM; do
    dev_path="/obsidion/dev/compose/$k"
    if v=$(dev_aws ssm get-parameter --with-decryption \
             --name "$dev_path" --query Parameter.Value --output text 2>/dev/null); then
      seed_param "mailgun-deliver/$k" "$v" "Mailgun $k (copied from dev/compose)"
    else
      echo "  ⚠  dev/compose missing: $dev_path  — populate manually"
    fi
  done
else
  echo "==> /mailgun-deliver/ — left to operator"
  cat <<EOF
  Skipped (re-run with --copy-mailgun-from-dev to mirror dev's creds).
  To populate manually:

    staging_put() {
      $(if [ -n "$STAGING_PROFILE" ]; then echo "aws --profile $STAGING_PROFILE --region $REGION"; else echo "aws --region $REGION"; fi) \\
        ssm put-parameter --overwrite --type SecureString \\
        --name "/obsidion/staging/mailgun-deliver/\$1" --value "\$2"
    }
    staging_put MAILGUN_API_KEY  '...'
    staging_put MAILGUN_DOMAIN   'mg.$DOMAIN'                 # or whatever you verified in Mailgun
    staging_put MAILGUN_FROM     'Obsidion <postmaster@mg.$DOMAIN>'
EOF
fi

# ── 6. Final report ───────────────────────────────────────────────────────────

echo
echo "=============================================================="
echo "Done seeding /obsidion/staging/*."
echo

# Detect any REPLACE / empty values still in the bundle so the operator
# knows what's outstanding.
echo "Outstanding REPLACE values (deploy will fail if any of these matter at runtime):"
staging_aws ssm get-parameters-by-path \
  --path /obsidion/staging/ --recursive --with-decryption \
  --query 'Parameters[?Value==`REPLACE`].Name' --output text \
  | tr '\t' '\n' | sed 's/^/  /' || true

echo
if [ -n "$L1_ADDR$DEPLOYER_ADDR" ]; then
  echo "Fund these L1 EOAs on Sepolia before running deploy-contracts-staging:"
  [ -n "$L1_ADDR" ]       && echo "  L1_PRIVATE_KEY:       $L1_ADDR   (≥ 0.5 Sepolia ETH)"
  [ -n "$DEPLOYER_ADDR" ] && echo "  DEPLOYER_PRIVATE_KEY: $DEPLOYER_ADDR   (≥ 0.05 Sepolia ETH for ENS rent + resolver deploy)"
  echo
fi

if [ -s "$BACKUP_FILE" ]; then
  echo "Backup of freshly generated values:"
  echo "  $BACKUP_FILE  (mode 0600)"
  echo
  echo "⚠ Move this file to an offline location (password manager, sealed"
  echo "  bag, hardware token) immediately. SSM is the runtime path, but"
  echo "  losing the staging AWS account without this file means the admin"
  echo "  Aztec address is unrecoverable + every staging contract is orphaned."
  echo
  echo "  Delete the file from this host once backed up:"
  echo "    shred -u $BACKUP_FILE        # if shred is available"
  echo "    rm -P $BACKUP_FILE           # macOS"
fi
