#!/usr/bin/env bash
# Verifies the PINNED resolver_circuit is internally consistent: the Solidity verifier regenerated from the pinned vk
# matches the committed PinnedResolverVerifier.sol. The resolver-service proves against this circuit on every resolve
# and the on-chain verifier is real, so a silent drift between the pinned vk and the pinned verifier would revert every
# on-chain resolve with no earlier signal. The circuit and its vk are pinned in @obsidion/contracts and the verifier in
# @obsidion/l1-contracts (internal-docs/conventions/pinned-contracts.md), so this gate only re-derives the verifier with the bb
# that proves at runtime and diffs it against the committed one.
#
# Usage: verifies only when the pinned vk or verifier changed since the last verify; --force always verifies.
#   ./packages/tooling/sandbox-env/scripts/build-oxide-resolver-circuit.sh [--force]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
CIRCUIT_DIR="$REPO_ROOT/packages/contracts/src/artifacts/target/resolver_circuit"
VK_PATH="$CIRCUIT_DIR/vk"
JSON_PATH="$CIRCUIT_DIR/resolver_circuit.json"
PINNED_VERIFIER="$REPO_ROOT/packages/l1-contracts/solidity/src/pinned/PinnedResolverVerifier.sol"
RESOLVER_PROOF="$REPO_ROOT/packages/resolver-proof"
STAMP="$CIRCUIT_DIR/.verified"

FORCE=0
[[ "${1:-}" == "--force" ]] && FORCE=1

for f in "$JSON_PATH" "$VK_PATH" "$PINNED_VERIFIER"; do
  [[ -f "$f" ]] || { echo "ERROR: pinned artifact $f not found — run \`pnpm bootstrap\` (it restores the pinned contracts)" >&2; exit 1; }
done
PIN_SHA="$(cat "$VK_PATH" "$PINNED_VERIFIER" | sha256sum | cut -d' ' -f1)"

if [[ "$FORCE" == "0" && "$(cat "$STAMP" 2>/dev/null)" == "$PIN_SHA" ]]; then
  echo "== resolver_circuit pin already verified; skipping. Use --force to re-verify. =="
  exit 0
fi

echo "== verifying resolver_circuit pin =="

# The verifier is only reproducible under the bb that proves at runtime, @obsidion/resolver-proof's bb.js; any other
# bb version can emit a different verifier template, so it reports a divergence that isn't one. Skip loudly when that
# bb is not the one installed: verifying with the wrong bb would fail closed on a non-problem and take the whole stack
# down with it, which is strictly worse than not verifying.
BB_DIR="${BB_DIR:-$(node -e "
  const path = require('node:path');
  let dir = path.dirname(require.resolve('@aztec-foundation/bb.js', { paths: ['$RESOLVER_PROOF'] }));
  while (path.basename(path.dirname(dir)) + '/' + path.basename(dir) !== '@aztec-foundation/bb.js') {
    const up = path.dirname(dir);
    if (up === dir) throw new Error('no @aztec-foundation/bb.js package dir above resolved entry');
    dir = up;
  }
  console.log(dir);
" 2>/dev/null || true)}"
if [[ -z "$BB_DIR" || ! -f "$BB_DIR/dest/node/bin/index.js" ]]; then
  echo "== SKIP: resolver_circuit pin unverified — @obsidion/resolver-proof's @aztec-foundation/bb.js is not installed. =="
  echo "   To verify here: pnpm install, or set BB_DIR to that bb.js package dir."
  exit 0
fi
BB_VERSION="$(node -p "require('$BB_DIR/package.json').version")"
PINNED_BB="$(node -p "require('$RESOLVER_PROOF/package.json').dependencies['@aztec-foundation/bb.js'].replace(/^v/, '')")"
if [[ "$BB_VERSION" != "$PINNED_BB" ]]; then
  echo "== SKIP: resolver_circuit pin unverified — resolved bb.js $BB_VERSION, resolver-proof pins $PINNED_BB. =="
  exit 0
fi
echo "   using @aztec-foundation/bb.js $BB_VERSION (resolver-proof's pin)"

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
FRESH_VERIFIER="$SCRATCH/PinnedResolverVerifier.sol"
node --no-warnings "$BB_DIR/dest/node/bin/index.js" write_solidity_verifier --scheme ultra_honk -k "$VK_PATH" -o "$FRESH_VERIFIER"

if ! diff -q "$FRESH_VERIFIER" "$PINNED_VERIFIER" > /dev/null; then
  echo "ERROR: the pinned resolver_circuit vk does NOT regenerate the committed PinnedResolverVerifier.sol." >&2
  echo "The pinned vk and the pinned on-chain verifier have diverged — every on-chain resolve will revert." >&2
  echo "Fresh:  $FRESH_VERIFIER" >&2
  echo "Pinned: $PINNED_VERIFIER" >&2
  echo "A new resolver circuit needs a new vk, verifier and Resolver module (internal-docs/conventions/pinned-contracts.md)." >&2
  exit 1
fi

echo "$PIN_SHA" > "$STAMP"
echo "== resolver_circuit pinned vk matches committed PinnedResolverVerifier.sol =="
echo "Artifacts: $JSON_PATH, $VK_PATH"
