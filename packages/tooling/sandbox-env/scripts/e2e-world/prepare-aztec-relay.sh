#!/usr/bin/env bash
# Builds the vendored aztec-relay packages that the relay e2e suites of @obsidion/app-e2e import: the L1 ABIs and
# bytecode (@aztec-relay/l1-contracts), the RelayLedger artifact and bindings (@aztec-relay/noir-contracts.js) and the
# relayer (@aztec-relay/relayer). It follows aztec-relay's own bootstrap, with the repository's pnpm install in place
# of its yarn one, so the relayer and the suites load one copy of each @aztec-labs package.
#
# Run it after `pnpm install` and a build that makes @aztec-relay/relay-lib's dest/ (`pnpm bootstrap`), with the Aztec
# toolchain's forge on PATH.
set -euo pipefail
SANDBOX_ENV_DIR=$(cd "$(dirname "$0")/../.." && pwd)
REPO_ROOT=$(cd "$SANDBOX_ENV_DIR/../../.." && pwd)
RELAY="$REPO_ROOT/vendor/aztec-relay"
RELAY_YP="$RELAY/yarn-project"
TSC="$REPO_ROOT/node_modules/.bin/tsc"
AZTEC_VERSION="${AZTEC_VERSION:-$(node -p "require('$SANDBOX_ENV_DIR/package.json').dependencies['@aztec-labs/aztec.js'].replace(/^v/, '')")}"
LOG_DIR="${SANDBOX_LOG_DIR:-/tmp/e2e-world-prepare-logs}"
mkdir -p "$LOG_DIR"
say() { echo "[aztec-relay prepare] $*"; }
# run <log name> <command...>: the command's output goes to a log, which is named when the command fails.
run() {
  local log="$LOG_DIR/aztec-relay-$1.log"
  shift
  "$@" >"$log" 2>&1 || { echo "aztec-relay: \`$*\` failed (see $log)"; exit 1; }
}

[ -f "$RELAY/bootstrap.sh" ] || { echo "vendor/aztec-relay is not checked out; run \`git submodule update --init vendor/aztec-relay\`"; exit 1; }
[ -f "$RELAY_YP/relay-lib/dest/index.js" ] || { echo "@aztec-relay/relay-lib is not built; run \`pnpm bootstrap\`"; exit 1; }
# aztec-relay's scripts unset these so that the toolchain's own nargo and bb compile the ledger.
unset NARGO BB BB_BINARY_PATH
export AZTEC_VERSIONED=1

# The Solidity sources import the rollup's from @aztec-foundation/l1-artifacts, which forge reads through the
# remappings of foundry.toml: node_modules of l1-contracts, which only its own yarn install makes.
say "L1 contracts (yarn install, forge build)"
[ -f "$RELAY/l1-contracts/node_modules/@aztec-foundation/l1-artifacts/package.json" ] ||
  (cd "$RELAY/l1-contracts" && run l1-install corepack yarn install --immutable)
(cd "$RELAY/l1-contracts" && run forge forge build --skip test)
(cd "$RELAY_YP/l1-contracts" && run gen-abis node scripts/gen_abis.mjs && rm -rf dest && run l1-tsc "$TSC" -p tsconfig.json)

say "RelayLedger (aztec compile)"
(cd "$RELAY/noir-projects/relay_ledger_contract" &&
  run ledger-compile aztec compile --silence-warnings --inliner-aggressiveness 0 --package relay_ledger_contract)

# generate-types.sh runs @aztec-labs/builder from yarn-project/node_modules. Nothing depends on the builder directly,
# so it is linked from the pnpm store, as `prepare.sh` links it for Oxide.
say "RelayLedger bindings (codegen)"
builder_dir=""
for candidate in \
  "$REPO_ROOT"/node_modules/.pnpm/@aztec-labs+builder@"$AZTEC_VERSION"/node_modules/@aztec-labs/builder \
  "$REPO_ROOT"/node_modules/.pnpm/@aztec-labs+builder@"$AZTEC_VERSION"_*/node_modules/@aztec-labs/builder; do
  [ -d "$candidate" ] && { builder_dir="$candidate"; break; }
done
[ -n "$builder_dir" ] || { echo "@aztec-labs/builder@$AZTEC_VERSION not in the pnpm store; run \`pnpm install\`"; exit 1; }
mkdir -p "$RELAY_YP/node_modules/@aztec-labs"
rm -rf "$RELAY_YP/node_modules/@aztec-labs/builder"
ln -sfn "$(realpath "$builder_dir")" "$RELAY_YP/node_modules/@aztec-labs/builder"
(cd "$RELAY_YP/noir-contracts.js" && rm -rf dest codegenCache.json && run ledger-codegen ./scripts/generate-types.sh &&
  run ledger-tsc "$TSC" -p tsconfig.json)

say "relayer (tsc)"
(cd "$RELAY_YP/relayer" && rm -rf dest && run relayer-tsc "$TSC" -p tsconfig.build.json)
say "OK"
