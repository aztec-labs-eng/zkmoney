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
#   ./packages/tooling/sandbox-env/scripts/build-oxide-resolver-circuit.sh          # verify if vendor/oxide changed, else skip
#   ./packages/tooling/sandbox-env/scripts/build-oxide-resolver-circuit.sh --force  # always verify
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

# The verifier is only reproducible under the bb the pin was MADE with: repin.sh takes it from
# @oxide/resolver-proof's @aztec/bb.js — the version that proves at runtime — and any other bb version
# can emit a different verifier template, so it reports a divergence that isn't one.
# resolver-proof is deliberately not a pnpm workspace member here (nothing in the wallet imports it),
# so that bb usually isn't installed; skip loudly then. Verifying with the wrong bb would fail closed
# on a non-problem and take the whole stack down with it, which is strictly worse than not verifying.
BB_DIR="${BB_DIR:-$(node -e "
  const path = require('node:path');
  let dir = path.dirname(require.resolve('@aztec/bb.js', { paths: ['$VENDOR/yarn-project/resolver-proof'] }));
  while (path.basename(path.dirname(dir)) + '/' + path.basename(dir) !== '@aztec/bb.js') {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('no @aztec/bb.js package dir above resolved entry');
    dir = up;
  }
  console.log(dir);
" 2>/dev/null || true)}"
if [[ -z "$BB_DIR" || ! -f "$BB_DIR/dest/node/bin/index.js" ]]; then
  echo "== SKIP: resolver_circuit pin unverified — @oxide/resolver-proof's @aztec/bb.js is not installed. =="
  echo "   Only that bb reproduces the pin; oxide's own \`repin.sh --check\` in CI is the authoritative gate."
  echo "   To verify here: yarn install in $VENDOR/yarn-project, or set BB_DIR to that bb.js package dir."
  exit 0
fi
BB_VERSION="$(node -p "require('$BB_DIR/package.json').version")"
# Without oxide's own install, resolution falls through to the wallet's hoisted bb.js.
PINNED_BB="$(node -p "require('$VENDOR/yarn-project/resolver-proof/package.json').dependencies['@aztec/bb.js']")"
if [[ "$BB_VERSION" != "$PINNED_BB" ]]; then
  echo "== SKIP: resolver_circuit pin unverified — resolved @aztec/bb.js $BB_VERSION, resolver-proof pins $PINNED_BB. =="
  echo "   To verify here: yarn install in $VENDOR/yarn-project, or set BB_DIR to that bb.js package dir."
  exit 0
fi
echo "   using @aztec/bb.js $BB_VERSION (resolver-proof's pin)"

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
FRESH_VERIFIER="$SCRATCH/PinnedResolverVerifier.sol"
# Same flags as repin.sh's write_verifier().
node --no-warnings "$BB_DIR/dest/node/bin/index.js" write_solidity_verifier --scheme ultra_honk -k "$VK_PATH" -o "$FRESH_VERIFIER"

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
