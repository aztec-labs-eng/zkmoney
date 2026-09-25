#!/usr/bin/env bash
# Import an externally-generated secp256k1 private key into a KMS key
# created with `origin = "EXTERNAL"` (i.e. byok = true on
# iac/modules/lib/kms-signing-key).
#
# The whole point of BYOK is that YOU keep the offline backup; this
# script only handles the import side of the dance. Generate + back up
# the key out-of-band first, then run this against the existing KMS key
# shell to make it usable.
#
# Usage:
#   ./iac/scripts/kms-import-material.sh \
#       --key-id alias/obsidion-prod-account-service-domain-owner \
#       --priv-pem ./my-l1-eoa.pem
#
# Where my-l1-eoa.pem is a PKCS#8-formatted secp256k1 private key:
#
#   openssl ecparam -name secp256k1 -genkey -noout -out raw.pem
#   openssl pkcs8 -topk8 -nocrypt -in raw.pem -out my-l1-eoa.pem
#
# *Store the PEM somewhere durable BEFORE running this script* (sealed
# bag in a safe, Shamir-split paper backup, hardware token, signed-and-
# encrypted file in three separate accounts — pick your poison). KMS
# is now the runtime path, not the backup.
#
# After import the key is in `Enabled` state and kms:Sign works. The
# imported material does not expire (KEY_MATERIAL_DOES_NOT_EXPIRE);
# re-importing the same material later (e.g. after disaster recovery)
# is idempotent — KMS recognises it as the same key.
#
# Reads AWS credentials via the standard SDK chain.

set -euo pipefail

usage() {
  cat <<EOF
Usage: $0 --key-id <kms-key-id-or-alias> --priv-pem <path>

Required:
  --key-id    KMS key identifier. Alias (alias/<name>) or key ID or ARN.
              The key MUST have been created with origin = EXTERNAL
              (byok = true on iac/modules/lib/kms-signing-key).
  --priv-pem  Path to a PKCS#8-PEM-encoded secp256k1 private key on disk.
              See header comment for how to generate.

Optional:
  --region    AWS region. Defaults to AWS_REGION env or eu-west-2.
  --help      Print this and exit.
EOF
}

KEY_ID=""
PRIV_PEM=""
REGION="${AWS_REGION:-eu-west-2}"

while [ $# -gt 0 ]; do
  case "$1" in
    --key-id)   KEY_ID="$2"; shift 2 ;;
    --priv-pem) PRIV_PEM="$2"; shift 2 ;;
    --region)   REGION="$2"; shift 2 ;;
    --help|-h)  usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage >&2; exit 1 ;;
  esac
done

[ -n "$KEY_ID" ]   || { echo "::error::--key-id required" >&2; usage >&2; exit 1; }
[ -n "$PRIV_PEM" ] || { echo "::error::--priv-pem required" >&2; usage >&2; exit 1; }
[ -f "$PRIV_PEM" ] || { echo "::error::PEM file not found: $PRIV_PEM" >&2; exit 1; }

for cmd in aws openssl jq; do
  command -v "$cmd" >/dev/null || { echo "::error::missing $cmd" >&2; exit 1; }
done

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

# 0. Sanity-check the input is a secp256k1 PKCS#8 key. Anything else
# silently produces a wrong-curve KMS key that will sign without
# matching the address you expect.
if ! openssl pkey -in "$PRIV_PEM" -noout 2>/dev/null; then
  echo "::error::$PRIV_PEM is not a valid PEM private key" >&2; exit 1
fi
curve=$(openssl pkey -in "$PRIV_PEM" -noout -text 2>/dev/null \
        | grep -i 'asn1 oid' | awk '{print $NF}' || true)
if [ "$curve" != "secp256k1" ]; then
  echo "::error::expected secp256k1 key, got OID '$curve'" >&2
  exit 1
fi

# 1. Convert PEM → DER (KMS wants the raw PKCS#8 DER bytes).
openssl pkcs8 -topk8 -nocrypt -in "$PRIV_PEM" -outform DER -out "$stage/priv.pk8.der"

# 2. Verify the target key is in PendingImport (origin = EXTERNAL,
# material not yet present). Anything else means we'd either re-import
# (allowed but worth surfacing) or hit a NotPendingImport error.
state=$(aws kms describe-key --region "$REGION" --key-id "$KEY_ID" \
         --query 'KeyMetadata.KeyState' --output text)
origin=$(aws kms describe-key --region "$REGION" --key-id "$KEY_ID" \
          --query 'KeyMetadata.Origin' --output text)

if [ "$origin" != "EXTERNAL" ]; then
  echo "::error::key origin is $origin, expected EXTERNAL. Re-create with byok=true." >&2
  exit 1
fi

case "$state" in
  PendingImport)
    echo "Key state: PendingImport. Proceeding."
    ;;
  Enabled)
    echo "WARNING: key state is Enabled — material is already imported."
    echo "Continuing will replace the existing material; the Ethereum"
    echo "address stays the same iff you provide identical key bytes."
    read -r -p "Type 'yes' to proceed: " ack
    [ "$ack" = "yes" ] || exit 1
    ;;
  *)
    echo "::error::unexpected key state: $state" >&2; exit 1 ;;
esac

# GetParametersForImport and ImportKeyMaterial reject aliases (unlike
# describe-key / get-public-key). Resolve to a concrete key ID.
KEY_ID=$(aws kms describe-key --region "$REGION" --key-id "$KEY_ID" \
          --query 'KeyMetadata.KeyId' --output text)

# 3. Get the wrapping public key + import token. Tokens expire after
# 24h; do the wrap+import in one shot (this script does both).
echo "Requesting wrapping parameters..."
aws kms get-parameters-for-import \
  --region "$REGION" \
  --key-id "$KEY_ID" \
  --wrapping-algorithm RSAES_OAEP_SHA_256 \
  --wrapping-key-spec RSA_4096 \
  > "$stage/params.json"

jq -r .PublicKey "$stage/params.json" | base64 -d > "$stage/wrap.pub.der"
jq -r .ImportToken "$stage/params.json" | base64 -d > "$stage/token.bin"

# 4. Wrap the PKCS#8-DER private key with the RSA-4096 OAEP-SHA256
# public key KMS just handed us. The wrapped blob is what we hand back.
echo "Wrapping key material..."
openssl pkeyutl -encrypt \
  -inkey "$stage/wrap.pub.der" -keyform DER -pubin \
  -in "$stage/priv.pk8.der" \
  -out "$stage/wrapped.bin" \
  -pkeyopt rsa_padding_mode:oaep \
  -pkeyopt rsa_oaep_md:sha256 \
  -pkeyopt rsa_mgf1_md:sha256

# 5. Import. KEY_MATERIAL_DOES_NOT_EXPIRE because we want the runtime
# to survive without re-import ceremonies; the offline backup is what
# protects us, not a forced rotation.
echo "Importing material..."
aws kms import-key-material \
  --region "$REGION" \
  --key-id "$KEY_ID" \
  --import-token "fileb://$stage/token.bin" \
  --encrypted-key-material "fileb://$stage/wrapped.bin" \
  --expiration-model KEY_MATERIAL_DOES_NOT_EXPIRE \
  >/dev/null

new_state=$(aws kms describe-key --region "$REGION" --key-id "$KEY_ID" \
             --query 'KeyMetadata.KeyState' --output text)
echo "Done. Key state: $new_state"

# 6. Print the derived Ethereum address so the operator can confirm it
# matches what the offline backup yields independently.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if addr=$(AWS_REGION="$REGION" pnpm --silent --dir "$SCRIPT_DIR/../../packages/tooling/kms-ops" address "$KEY_ID" 2>/dev/null); then
  echo "Ethereum address: $addr"
  echo "(Verify against your offline-derived address before funding.)"
else
  echo "Could not derive the KMS address; run the kms-ops address command after installing the workspace." >&2
fi
