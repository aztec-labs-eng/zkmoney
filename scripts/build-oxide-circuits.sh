#!/usr/bin/env bash
# Compiles the Oxide refund circuits and the resolver circuit and checks them against their L1
# verifiers. Invoked via `pnpm build:oxide-circuits`.
#
# The refund circuits are in vendor/oxide/noir-projects and the resolver circuit is in
# packages/contracts/circuits. For each circuit, the script does the same steps as Oxide's
# verifier build:
#   1. `aztec-nargo compile` writes target/<circuit>.json. @oxide/refund-proof imports the
#      refund circuits from there.
#   2. `aztec-bb write_vk` writes the EVM-targeted Honk vk to target/keys/vk.
#   3. `aztec-bb write_solidity_verifier` writes a Solidity verifier from the vk.
#      The script compares it with the verifier that the L1 contracts use: OxidePortal's in
#      vendor/oxide/l1-contracts for the refund proofs, and the Resolver module's in
#      packages/l1-contracts/solidity for the resolver proofs. A difference fails the build.
set -euo pipefail

REPO_ROOT=$(git rev-parse --show-toplevel)

# circuit package dir : verifier path, both under the repository root : extra `write_solidity_verifier` flags.
# The refund verifiers use --disable_zk. The resolver verifier keeps zk on.
CIRCUITS=(
  "vendor/oxide/noir-projects/frozen_notes_refund:vendor/oxide/l1-contracts/src/generated/FrozenNotesRefundVerifier.sol:--disable_zk"
  "vendor/oxide/noir-projects/frozen_deposits_refund:vendor/oxide/l1-contracts/src/generated/FrozenDepositsRefundVerifier.sol:--disable_zk"
  "vendor/oxide/noir-projects/unprocessed_deposit_refund:vendor/oxide/l1-contracts/src/generated/UnprocessedDepositRefundVerifier.sol:--disable_zk"
  "packages/contracts/circuits/resolver_circuit:packages/l1-contracts/solidity/src/pinned/PinnedResolverVerifier.sol:"
)

for tool in aztec-nargo aztec-bb jq; do
  command -v "$tool" >/dev/null 2>&1 || { echo "ERROR: $tool not found on PATH. Install the Aztec toolchain 6.0.0." >&2; exit 1; }
done

WORK_DIR=$(mktemp -d)
trap 'rm -r "$WORK_DIR"' EXIT

for entry in "${CIRCUITS[@]}"; do
  IFS=: read -r package verifier extra_flags <<<"$entry"
  dir="$REPO_ROOT/$package"
  name=$(basename "$package")

  echo "==> aztec-nargo compile $name"
  (cd "$dir" && aztec-nargo compile --silence-warnings --package "$name")

  json="$dir/target/$name.json"
  [[ -f "$json" ]] || { echo "ERROR: aztec-nargo did not write $json" >&2; exit 1; }

  mkdir -p "$dir/target/keys"
  jq -r '.bytecode' "$json" | base64 -d | gunzip \
    | aztec-bb write_vk --scheme ultra_honk --oracle_hash keccak -b - -o "$dir/target/keys"

  generated="$WORK_DIR/$(basename "$verifier")"
  # $extra_flags is empty or one flag, so it is not quoted.
  # shellcheck disable=SC2086
  aztec-bb write_solidity_verifier --scheme ultra_honk $extra_flags -k "$dir/target/keys/vk" -o "$generated"
  if ! cmp -s "$generated" "$REPO_ROOT/$verifier"; then
    echo "ERROR: the $name vk does not match $verifier" >&2
    exit 1
  fi
  echo "$name matches $verifier"
done
