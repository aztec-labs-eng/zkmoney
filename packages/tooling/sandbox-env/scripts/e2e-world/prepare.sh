#!/usr/bin/env bash
# The build prerequisites of the E2E world, as `sandbox-up.sh` step 3 makes them (this is that step, without the
# rest of the stack): the built @obsidion/core, the vendored oxide packages, and the generated @oxide/noir-contracts.js.
# Idempotent and stamped, so a second run is quick.
set -euo pipefail
SANDBOX_ENV_DIR=$(cd "$(dirname "$0")/../.." && pwd)
REPO_ROOT=$(cd "$SANDBOX_ENV_DIR/../../.." && pwd)
VENDOR_YP="$REPO_ROOT/vendor/oxide/yarn-project"
AZTEC_VERSION="${AZTEC_VERSION:-$(node -p "require('$SANDBOX_ENV_DIR/package.json').dependencies['@aztec-labs/aztec.js'].replace(/^v/, '')")}"
AZTEC_BIN_DIR="$HOME/.aztec/versions/$AZTEC_VERSION/bin"
LOG_DIR="${SANDBOX_LOG_DIR:-/tmp/e2e-world-prepare-logs}"
mkdir -p "$LOG_DIR"
say() { echo "[e2e-world prepare] $*"; }

# ── 3. Vendored oxide packages + generated noir-contracts.js ────────────────
say "building vendored @oxide/* (idempotent)"
# The deploy scripts read their version pins from @obsidion/core's BUILT output; a stale dist
# silently deploys under the previous keys. WEB_DEPS_BUILT (the CI3 bootstrap.sh, after pnpm build:web-deps) says it
# is current, and a rebuild there would delete it under tests already running against it.
mkdir -p "$LOG_DIR"
if [ -z "${WEB_DEPS_BUILT:-}" ]; then
  (cd "$REPO_ROOT/packages/core" && pnpm build) > "$LOG_DIR/core-build.log" 2>&1 || {
    echo "@obsidion/core build failed (see $LOG_DIR/core-build.log)"; exit 1; }
fi
(cd "$REPO_ROOT" && node packages/oxide-build/scripts/build-oxide-tee.mjs) > "$LOG_DIR/oxide-vendor.log" 2>&1

# The token and Broadcaster reuse `pnpm build-contracts`' artifacts, which @obsidion/contracts and the relayer and
# resolver runtime builds read too, so every deploy and binding uses one class.
BUILT_ARTIFACTS=(
  "$REPO_ROOT/packages/contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json"
  "$REPO_ROOT/packages/contracts/src/artifacts/target/broadcaster_contract/broadcaster_contract-Broadcaster.json"
)
for artifact in "${BUILT_ARTIFACTS[@]}"; do
  [ -f "$artifact" ] || { echo "missing $artifact; run \`pnpm build-contracts\`"; exit 1; }
done
# Stamped by vendor SHA and those artifacts: deploySandboxOxide deploys the Broadcaster THROUGH this package, so a
# dest left over from an older pin or build silently deploys the old contract class even after a full sandbox wipe.
NC_STAMP="$VENDOR_YP/noir-contracts.js/dest/.vendor-sha"
NC_KEY="$(git -C "$REPO_ROOT/vendor/oxide" rev-parse HEAD) $(cat "${BUILT_ARTIFACTS[@]}" | cksum)"
if [ ! -f "$VENDOR_YP/noir-contracts.js/dest/Broadcaster.js" ] || [ "$(cat "$NC_STAMP" 2>/dev/null)" != "$NC_KEY" ]; then
  say "materializing @oxide/noir-contracts.js (compile + codegen + tsc)"
  NOIR_PROJECTS="$REPO_ROOT/vendor/oxide/noir-projects"
  for artifact in "${BUILT_ARTIFACTS[@]}"; do
    pkg=$(basename "$(dirname "$artifact")")
    mkdir -p "$NOIR_PROJECTS/$pkg/target" && cp "$artifact" "$NOIR_PROJECTS/$pkg/target/"
  done
  COMPILE_PIDS=()
  for pkg in passkey_test_account_contract name_notification_test_contract; do
    { PATH="$AZTEC_BIN_DIR:$PATH" "$NOIR_PROJECTS/bootstrap.sh" "$pkg" > "$LOG_DIR/noir-compile-$pkg.log" 2>&1 ||
      { echo "oxide L2 compile of $pkg failed (see $LOG_DIR/noir-compile-$pkg.log)"; exit 1; }; } &
    COMPILE_PIDS+=("$!")
  done
  compile_failed=0
  for pid in "${COMPILE_PIDS[@]}"; do wait "$pid" || compile_failed=1; done
  [ "$compile_failed" = 0 ] || exit 1
  # generate-types.sh expects @aztec-labs/builder under yarn-project/node_modules; link the repo's pin.
  # It's nobody's direct dependency (pnpm pulls it in under @aztec-labs/pxe), so there's no hoisted copy
  # to resolve — reach into the store.
  mkdir -p "$VENDOR_YP/node_modules/@aztec-labs"
  # Match the version exactly, testing candidates rather than globbing: a bare `*` also matches
  # prerelease siblings of the same release (`5.2.0-nightly.<date>` sorts BEFORE
  # `5.2.0_<peerhash>`, since `-` < `_`), so a store holding both a nightly and its release would
  # silently link the nightly builder. Both pnpm layouts are candidates — bare, and peer-suffixed.
  builder_dir=""
  for candidate in \
    "$REPO_ROOT"/node_modules/.pnpm/@aztec-labs+builder@"$AZTEC_VERSION"/node_modules/@aztec-labs/builder \
    "$REPO_ROOT"/node_modules/.pnpm/@aztec-labs+builder@"$AZTEC_VERSION"_*/node_modules/@aztec-labs/builder; do
    [ -d "$candidate" ] && { builder_dir="$candidate"; break; }
  done
  [ -n "$builder_dir" ] || { echo "@aztec-labs/builder@$AZTEC_VERSION not in the pnpm store — run \`pnpm install\`"; exit 1; }
  # `ln -sfn TARGET DIR` when DIR already exists as a directory (oxide's own yarn-installed
  # @aztec-labs/builder) creates DIR/builder instead of replacing DIR. generate-types.sh then keeps
  # running the vendor dest against current nargo artifacts and dies in getStorageLayout.
  rm -rf "$VENDOR_YP/node_modules/@aztec-labs/builder"
  ln -sfn "$(realpath "$builder_dir")" "$VENDOR_YP/node_modules/@aztec-labs/builder"
  (cd "$VENDOR_YP/noir-contracts.js" && ./scripts/generate-types.sh && ./node_modules/.bin/tsc -p tsconfig.json) \
    > "$LOG_DIR/noir-contracts-codegen.log" 2>&1 || {
    echo "noir-contracts.js codegen failed (see $LOG_DIR/noir-contracts-codegen.log)"; exit 1; }
  echo "$NC_KEY" > "$NC_STAMP"
fi
say "@oxide/noir-contracts.js OK"

# The resolver's and relayer's runtime copies (each builds once per vendor pin; a stamp skips it after).
say "resolver and relayer runtimes"
(cd "$SANDBOX_ENV_DIR/resolver-service" && ./run.sh --build-only > "$LOG_DIR/resolver-build.log" 2>&1) &
RESOLVER_BUILD=$!
(cd "$SANDBOX_ENV_DIR/oxide-relayer" && pnpm build:test > "$LOG_DIR/relayer-build.log" 2>&1) &
RELAYER_BUILD=$!
wait $RESOLVER_BUILD || { echo "resolver build failed (see $LOG_DIR/resolver-build.log)"; exit 1; }
wait $RELAYER_BUILD || { echo "relayer build failed (see $LOG_DIR/relayer-build.log)"; exit 1; }
say "runtimes OK"
