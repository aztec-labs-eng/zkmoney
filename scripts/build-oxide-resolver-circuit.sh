#!/usr/bin/env bash
# Compiles vendor/oxide's resolver_circuit (nargo + bb write_vk) and verifies the freshly-built vk
# matches the checked-in ResolverVerifier.sol. The resolver-service proves against this circuit on
# every resolve and the on-chain verifier is real, so a silent drift between the two would revert
# every on-chain resolve with no earlier signal.
#
# Usage:
#   ./scripts/build-oxide-resolver-circuit.sh          # build if vendor/oxide changed, else skip
#   ./scripts/build-oxide-resolver-circuit.sh --force  # always rebuild
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
VENDOR="$REPO_ROOT/vendor/oxide"
NOIR_PROJECTS="$VENDOR/noir-projects"
L1_CONTRACTS="$VENDOR/l1-contracts"
CIRCUIT_DIR="$NOIR_PROJECTS/resolver_circuit"
VK_PATH="$CIRCUIT_DIR/target/keys/vk"
JSON_PATH="$CIRCUIT_DIR/target/resolver_circuit.json"
CHECKED_IN_VERIFIER="$L1_CONTRACTS/src/generated/ResolverVerifier.sol"
STAMP="$CIRCUIT_DIR/target/.vendor-sha"
VENDOR_SHA="$(git -C "$VENDOR" rev-parse HEAD)"

FORCE=0
[[ "${1:-}" == "--force" ]] && FORCE=1

if [[ "$FORCE" == "0" && -f "$VK_PATH" && -f "$JSON_PATH" && "$(cat "$STAMP" 2>/dev/null)" == "$VENDOR_SHA" ]]; then
  echo "== resolver_circuit artifacts up to date (vendor $VENDOR_SHA); skipping. Use --force to rebuild. =="
  exit 0
fi

echo "== compiling resolver_circuit (vendor $VENDOR_SHA) =="
(cd "$NOIR_PROJECTS" && ./bootstrap.sh resolver_circuit)

[[ -f "$JSON_PATH" ]] || { echo "ERROR: expected $JSON_PATH after compile, not found" >&2; exit 1; }
[[ -f "$VK_PATH" ]] || { echo "ERROR: expected $VK_PATH after compile, not found" >&2; exit 1; }

# Regenerate the Solidity verifier from the fresh vk into a scratch path and diff it against the
# checked-in one, using the same bb (and the same --scheme, no --disable_zk) that
# l1-contracts/bootstrap.sh's generate_verifier() uses for ResolverVerifier specifically.
BB="${BB:-$L1_CONTRACTS/node_modules/.bin/bb}"
[[ -x "$BB" ]] || BB="$(command -v bb || true)"
[[ -n "$BB" && -x "$BB" ]] || { echo "ERROR: bb not found; run 'yarn install' in $L1_CONTRACTS or set BB=" >&2; exit 1; }

[[ -f "$CHECKED_IN_VERIFIER" ]] || {
  echo "ERROR: checked-in verifier not found at $CHECKED_IN_VERIFIER" >&2
  echo "Run '(cd $L1_CONTRACTS && ./bootstrap.sh generate)' and commit the result before proceeding." >&2
  exit 1
}

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
FRESH_VERIFIER="$SCRATCH/ResolverVerifier.sol"
"$BB" write_solidity_verifier --scheme ultra_honk -k "$VK_PATH" -o "$FRESH_VERIFIER"

if ! diff -q "$FRESH_VERIFIER" "$CHECKED_IN_VERIFIER" > /dev/null; then
  echo "ERROR: the freshly-compiled resolver_circuit vk does NOT match the checked-in ResolverVerifier.sol." >&2
  echo "The circuit and the on-chain verifier have diverged — every on-chain resolve will revert." >&2
  echo "Fresh:      $FRESH_VERIFIER" >&2
  echo "Checked-in: $CHECKED_IN_VERIFIER" >&2
  echo "Regenerate with '(cd $L1_CONTRACTS && ./bootstrap.sh generate)' and commit the result." >&2
  exit 1
fi

echo "$VENDOR_SHA" > "$STAMP"
echo "== resolver_circuit vk matches checked-in ResolverVerifier.sol =="
echo "Artifacts: $JSON_PATH, $VK_PATH"
