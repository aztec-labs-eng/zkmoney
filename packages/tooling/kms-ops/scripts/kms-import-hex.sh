#!/usr/bin/env bash
# kms-import-hex.sh — import a RAW hex secp256k1 private key (0x… or bare, the
# form `cast wallet new` prints) into a byok=true KMS key. Wraps the 32-byte
# scalar as a PKCS#8 secp256k1 PEM, then delegates to kms-import-material.sh.
#
# Defaults --key-id to the prod account-service domainOwner (via `terraform
# output`), so from the repo root:
#     packages/tooling/kms-ops/scripts/kms-import-hex.sh
# reads the key from a hidden prompt and imports it into that key. Override the
# target with --key-id <alias|key-id|arn>, or pipe the hex on stdin.
#
# The key is read from a hidden prompt (or stdin if piped) — never a CLI arg, so
# it can't leak via `ps`/shell history. A temp PEM is written and removed on
# exit. kms-import-material.sh attempts to print the derived ETH address on success;
# confirm it matches the expected domainOwner (the Registry-authorized address).
#
# Requires: openssl, xxd, terraform, plus kms-import-material.sh's deps (aws, jq,
# pnpm and a workspace install). Run in a shell with prod AWS credentials.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KEY_ID=""
REGION=""
while [ $# -gt 0 ]; do
  case "$1" in
    --key-id) KEY_ID="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    -h | --help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 1 ;;
  esac
done

# Default target: the prod domainOwner KMS key (the joint root's prod TF_DATA_DIR).
if [ -z "$KEY_ID" ]; then
  KEY_ID="$(TF_DATA_DIR=.terraform-prod terraform -chdir="$SCRIPT_DIR/../../../../iac/zkmoney-app" output -raw domain_owner_alias)" \
    || { echo "error: couldn't read domain_owner_alias from iac/zkmoney-app (init/apply as prod first, or pass --key-id)" >&2; exit 1; }
fi

# Read the raw hex: hidden prompt if interactive, else stdin.
if [ -t 0 ]; then
  read -rs -p "raw private key (0x… or bare hex): " HEX; echo >&2
else
  read -r HEX
fi
HEX="$(printf '%s' "${HEX#0x}" | tr -d '[:space:]')"
printf '%s' "$HEX" | grep -qiE '^[0-9a-f]{64}$' \
  || { echo "error: expected 64 hex chars (32-byte secp256k1 key); 0x prefix optional" >&2; exit 1; }

# Wrap the scalar as a SEC1 secp256k1 ECPrivateKey DER, convert to a PKCS#8 PEM.
PEM=""
trap 'rm -f "${PEM:-}" 2>/dev/null || true' EXIT
PEM="$(mktemp)"
printf '302e0201010420%sa00706052b8104000a' "$HEX" | xxd -r -p \
  | openssl ec -inform DER -outform PEM 2>/dev/null \
  | openssl pkcs8 -topk8 -nocrypt -out "$PEM"
unset HEX

# kms-import-material.sh validates the curve, wraps + imports the material, and
# prints the derived address.
cmd=("$SCRIPT_DIR/kms-import-material.sh" --key-id "$KEY_ID" --priv-pem "$PEM")
[ -n "$REGION" ] && cmd+=(--region "$REGION")
echo "importing into: $KEY_ID" >&2
"${cmd[@]}"
