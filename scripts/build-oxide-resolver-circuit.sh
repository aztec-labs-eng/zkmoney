#!/usr/bin/env bash
# Verifies vendor/oxide's PINNED resolver_circuit is internally consistent: the Solidity verifier
# regenerated from the committed vk matches the committed PinnedResolverVerifier.sol. The
# resolver-service proves against this circuit on every resolve and the on-chain verifier is real, so
# a silent drift between the pinned vk and the pinned verifier would revert every on-chain resolve
# with no earlier signal. The circuit is committed under pinned/ (no noir compile); oxide's repin.sh
# owns regenerating the pin, so this gate only re-derives the verifier with the same bb flags repin.sh
# uses and diffs it against the committed one.
#
# Usage:
#   ./scripts/build-oxide-resolver-circuit.sh          # verify if vendor/oxide changed, else skip
#   ./scripts/build-oxide-resolver-circuit.sh --force  # always verify
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
VENDOR="$REPO_ROOT/vendor/oxide"
L1_CONTRACTS="$VENDOR/l1-contracts"
CIRCUIT_DIR="$VENDOR/noir-projects/resolver_circuit"
VK_PATH="$CIRCUIT_DIR/pinned/vk"
JSON_PATH="$CIRCUIT_DIR/pinned/resolver_circuit.json"
PINNED_VERIFIER="$L1_CONTRACTS/src/pinned/PinnedResolverVerifier.sol"
STAMP="$CIRCUIT_DIR/target/.vendor-sha"
VENDOR_SHA="$(git -C "$VENDOR" rev-parse HEAD)"

FORCE=0
[[ "${1:-}" == "--force" ]] && FORCE=1

for f in "$JSON_PATH" "$VK_PATH" "$PINNED_VERIFIER"; do
  [[ -f "$f" ]] || { echo "ERROR: pinned artifact $f not found — is vendor/oxide checked out at $VENDOR_SHA?" >&2; exit 1; }
done

if [[ "$FORCE" == "0" && "$(cat "$STAMP" 2>/dev/null)" == "$VENDOR_SHA" ]]; then
  echo "== resolver_circuit pin already verified (vendor $VENDOR_SHA); skipping. Use --force to re-verify. =="
  exit 0
fi

echo "== verifying resolver_circuit pin (vendor $VENDOR_SHA) =="

# Regenerate the Solidity verifier from the pinned vk into a scratch path and diff it against the
# committed PinnedResolverVerifier.sol, using the same bb (and the same --scheme, no --disable_zk)
# that repin.sh's write_verifier() and l1-contracts/bootstrap.sh's generate_verifier() use.
BB="${BB:-$L1_CONTRACTS/node_modules/.bin/bb}"
[[ -x "$BB" ]] || BB="$(command -v bb || true)"
[[ -n "$BB" && -x "$BB" ]] || { echo "ERROR: bb not found; run 'yarn install' in $L1_CONTRACTS or set BB=" >&2; exit 1; }

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
FRESH_VERIFIER="$SCRATCH/PinnedResolverVerifier.sol"
"$BB" write_solidity_verifier --scheme ultra_honk -k "$VK_PATH" -o "$FRESH_VERIFIER"

if ! diff -q "$FRESH_VERIFIER" "$PINNED_VERIFIER" > /dev/null; then
  echo "ERROR: the pinned resolver_circuit vk does NOT regenerate the committed PinnedResolverVerifier.sol." >&2
  echo "The pinned vk and the pinned on-chain verifier have diverged — every on-chain resolve will revert." >&2
  echo "Fresh:  $FRESH_VERIFIER" >&2
  echo "Pinned: $PINNED_VERIFIER" >&2
  echo "Re-pin upstream ('(cd $CIRCUIT_DIR && ./repin.sh)') and re-vendor, or revert the vk/verifier change." >&2
  exit 1
fi

mkdir -p "$(dirname "$STAMP")"
echo "$VENDOR_SHA" > "$STAMP"
echo "== resolver_circuit pinned vk matches committed PinnedResolverVerifier.sol =="
echo "Artifacts: $JSON_PATH, $VK_PATH"
