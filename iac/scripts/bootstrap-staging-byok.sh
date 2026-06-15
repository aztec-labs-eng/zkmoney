#!/usr/bin/env bash
# TEMPORARY — one-shot script for first staging bring-up. Delete (and the
# ./pems/ output dir) after the BYOK keys are imported + verified.
#
# Reuses dev's existing secp256k1 keys for staging's two BYOK KMS shells
# (bridge-relayer L1 EOA + ens-gateway CCIP-Read signer) so we don't have
# to fund a fresh Sepolia EOA or re-register a new signer address on the
# OffchainResolver.
#
# Three phases, separated because `terraform apply` has to run between
# steps 1 and 2:
#
#   1. prep   — Pull dev hex from SSM, convert each to PKCS#8 PEM in ./pems/,
#               print derived EOA addresses for sanity-checking.
#   2. (operator) cd iac/envs/staging && terraform apply
#               Creates the BYOK shells in PendingImport.
#   3. import — Call kms-import-material.sh for each PEM against the
#               freshly-created KMS shells.
#   4. verify — Confirm both KMS keys reached Enabled state + secrets
#               validator passes.
#
# Usage (run from repo root):
#   ./iac/scripts/bootstrap-staging-byok.sh prep
#   cd iac/envs/staging && terraform apply && cd -
#   ./iac/scripts/bootstrap-staging-byok.sh import
#   ./iac/scripts/bootstrap-staging-byok.sh verify
#
# Optional: skip gateway signer reuse + use fresh AWS-generated material
# instead by editing GATEWAY_SOURCE_SSM_PATH below to "" before `prep`,
# then generate a fresh PEM with:
#   openssl ecparam -name secp256k1 -genkey -noout |
#     openssl pkcs8 -topk8 -nocrypt -out ./pems/gateway-signer.pem
#
# Requirements:
#   - aws CLI, python3 with `cryptography` + `eth-account`, openssl, jq
#   - AWS creds with ssm:GetParameter on /obsidion/dev/* + kms:*
#     on the two staging KMS keys

set -euo pipefail

REGION="${AWS_REGION:-eu-west-2}"
PEM_DIR="$(pwd)/pems"

RELAYER_SOURCE_SSM_PATH="/obsidion/dev/bridge-relayer/RELAYER_PRIVATE_KEY"
GATEWAY_SOURCE_SSM_PATH="/obsidion/dev/ens-gateway/GATEWAY_SIGNER_PRIVATE_KEY"

RELAYER_KMS_ALIAS="alias/obsidion-staging-bridge-relayer-l1-eoa"
GATEWAY_KMS_ALIAS="alias/obsidion-staging-ens-gateway-signer"

RELAYER_PEM="$PEM_DIR/relayer-l1-eoa.pem"
GATEWAY_PEM="$PEM_DIR/gateway-signer.pem"

# ─── helpers ────────────────────────────────────────────────────────────────

prep_one() {
  local dev_ssm_path="$1"
  local out_pem="$2"
  local label="$3"

  if [ -z "$dev_ssm_path" ]; then
    echo "==> Skipping $label (source path empty — generate fresh manually if needed)"
    return 0
  fi

  echo "==> Pulling $label hex from $dev_ssm_path"
  local hex
  hex=$(aws ssm get-parameter --region "$REGION" --with-decryption \
    --name "$dev_ssm_path" --query Parameter.Value --output text)
  hex="${hex#0x}"

  echo "==> Converting $label to PKCS#8 PEM → $out_pem"
  HEX_FOR_PY="$hex" python3 - "$out_pem" <<'PY'
import os, sys
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PrivateFormat, NoEncryption
hex_key = os.environ["HEX_FOR_PY"]
out_path = sys.argv[1]
priv = ec.derive_private_key(int(hex_key, 16), ec.SECP256K1())
with open(out_path, "wb") as f:
    f.write(priv.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()))
PY
  chmod 600 "$out_pem"

  echo "==> Verifying PEM parses + reports curve"
  openssl pkey -in "$out_pem" -noout -text > /dev/null

  echo "==> $label EOA address:"
  HEX_FOR_PY="$hex" python3 -c \
    "import os; from eth_account import Account; print('   ', Account.from_key('0x' + os.environ['HEX_FOR_PY']).address)"
  echo
}

require_pem() {
  [ -f "$1" ] || { echo "::error::missing PEM at $1 — run \`$0 prep\` first" >&2; exit 1; }
}

# ─── phases ─────────────────────────────────────────────────────────────────

cmd="${1:-}"
case "$cmd" in
  prep)
    mkdir -p "$PEM_DIR"
    chmod 700 "$PEM_DIR"
    prep_one "$RELAYER_SOURCE_SSM_PATH" "$RELAYER_PEM" "bridge-relayer L1 EOA"
    prep_one "$GATEWAY_SOURCE_SSM_PATH" "$GATEWAY_PEM" "ens-gateway CCIP-Read signer"
    cat <<EOF

PEMs ready at $PEM_DIR/.
BACK THEM UP OFFLINE before continuing — these are your disaster-recovery copies.

Next:
  cd iac/envs/staging && terraform apply
  ./iac/scripts/bootstrap-staging-byok.sh import
EOF
    ;;

  import)
    require_pem "$RELAYER_PEM"
    require_pem "$GATEWAY_PEM"
    ./iac/scripts/kms-import-material.sh \
      --key-id "$RELAYER_KMS_ALIAS" --priv-pem "$RELAYER_PEM" --region "$REGION"
    ./iac/scripts/kms-import-material.sh \
      --key-id "$GATEWAY_KMS_ALIAS" --priv-pem "$GATEWAY_PEM" --region "$REGION"
    echo
    echo "Imports submitted. Run \`$0 verify\` to confirm Enabled state."
    ;;

  verify)
    fail=0
    for alias in "$RELAYER_KMS_ALIAS" "$GATEWAY_KMS_ALIAS"; do
      state=$(aws kms describe-key --region "$REGION" --key-id "$alias" \
        --query KeyMetadata.KeyState --output text)
      printf '%-55s %s\n' "$alias" "$state"
      [ "$state" = "Enabled" ] || fail=1
    done
    if [ $fail -ne 0 ]; then
      echo "::error::at least one key is not Enabled — check the import output above" >&2
      exit 1
    fi
    echo
    echo "Both KMS keys Enabled. Running secrets validator:"
    ./iac/scripts/validate-staging-secrets.sh
    ;;

  *)
    echo "Usage: $0 {prep|import|verify}" >&2
    exit 1
    ;;
esac
