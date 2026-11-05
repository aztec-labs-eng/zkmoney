#!/usr/bin/env bash
# Runs oxide's upstream resolver-service (the CCIP deposit-address gateway + SIPA watcher) from
# source at the vendor/oxide pin, against the local sandbox.
#
# Built and run from a SELF-CONTAINED COPY of vendor/oxide/yarn-project under ./runtime
# (gitignored) — see ../oxide-relayer/run.sh for why: an in-tree yarn build mixes
# pnpm's and yarn's copies of @aztec-labs/foundation and `instanceof EthAddress` checks fail at runtime.
# This directory is deliberately NOT a pnpm workspace member for the same reason.
#
# Usage:
#   ./run.sh [--rebuild] [--build-only]
#   Config comes from .env.sandbox (written by deploySandboxOxide.ts).
set -euo pipefail

SERVICE_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(git -C "$SERVICE_DIR" rev-parse --show-toplevel)"
VENDOR="$REPO_ROOT/vendor/oxide"
WORKDIR="${RESOLVER_WORKDIR:-$SERVICE_DIR/runtime}"
STAMP="$WORKDIR/.vendor-sha"
# oxide's in-process rate limiter (OXIDE_RESOLVER_REDIS_URL=memory:), applied to the copy until the pin carries it
# (docs/conventions/dependency-patches.md). A change to the patch rebuilds the copy.
PATCH="$SERVICE_DIR/patches/memory-rate-limiter.patch"
VENDOR_SHA="$(git -C "$VENDOR" rev-parse HEAD) $(sha256sum "$PATCH" | cut -c1-64)"

CIRCUIT_JSON="$VENDOR/noir-projects/resolver_circuit/pinned/resolver_circuit.json"
CIRCUIT_VK="$VENDOR/noir-projects/resolver_circuit/pinned/vk"
RUNTIME_CIRCUIT_PINNED_JSON="$WORKDIR/noir-projects/resolver_circuit/pinned/resolver_circuit.json"
RUNTIME_CIRCUIT_PINNED_VK="$WORKDIR/noir-projects/resolver_circuit/pinned/vk"
[[ -f "$CIRCUIT_JSON" && -f "$CIRCUIT_VK" ]] || {
  echo "ERROR: pinned resolver_circuit artifacts not found in vendor/oxide — is the submodule checked out?" >&2
  exit 1
}

ENV_FILE="${ENV_FILE:-$SERVICE_DIR/.env.sandbox}"
if [[ -f "$ENV_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
    key="${line%%=*}"; val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ -z "$key" ]] && continue
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    if [[ -z "${!key:-}" ]]; then export "$key=$val"; fi
  done < "$ENV_FILE"
fi

REBUILD=0
BUILD_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --rebuild) REBUILD=1 ;;
    --build-only) BUILD_ONLY=1 ;;
    *) echo "usage: ./run.sh [--rebuild] [--build-only]" >&2; exit 1 ;;
  esac
done

if [[ ! -f "$WORKDIR/yarn-project/resolver-service/dest/main.js" || "$REBUILD" == "1" || "$(cat "$STAMP" 2>/dev/null)" != "$VENDOR_SHA" || ! -f "$RUNTIME_CIRCUIT_PINNED_JSON" || ! -f "$RUNTIME_CIRCUIT_PINNED_VK" ]]; then
  echo "== building resolver-service runtime copy in $WORKDIR (vendor $VENDOR_SHA) =="
  mkdir -p "$WORKDIR"
  rsync -a --delete --exclude node_modules --exclude dest "$VENDOR/yarn-project" "$WORKDIR/"
  # The copy is no repository. Inside the wallet's, git apply would skip every path outside the current directory.
  (cd "$WORKDIR" && GIT_CEILING_DIRECTORIES="$(dirname "$WORKDIR")" git apply "$PATCH")
  mkdir -p "$WORKDIR/noir-projects/resolver_circuit/pinned"
  cp "$CIRCUIT_JSON" "$CIRCUIT_VK" "$WORKDIR/noir-projects/resolver_circuit/pinned/"
  # resolver-service's dependency chain (@oxide/oxide-client / @oxide/noir-contracts.js) also reads
  # the oxide_token_contract + broadcaster_contract artifacts — same source oxide-relayer/run.sh
  # copies from: this repo's own pre-built copy (matches the deployed bytecode's class id).
  for pkg in oxide_token_contract broadcaster_contract; do
    mkdir -p "$WORKDIR/noir-projects/$pkg/target"
    cp "$REPO_ROOT/packages/contracts/src/artifacts/target/$pkg/"*.json "$WORKDIR/noir-projects/$pkg/target/"
  done
  # @oxide/noir-contracts.js also binds oxide's test contracts, which the wallet does not bundle;
  # the vendor tree compiles them (packages/tooling/sandbox-env/scripts/dev-env/sandbox-up.sh runs
  # that bootstrap).
  for pkg in passkey_test_account_contract:PasskeyTestAccount name_notification_test_contract:NameNotificationTest; do
    dir="${pkg%%:*}"
    target="$VENDOR/noir-projects/$dir/target"
    [[ -f "$target/$dir-${pkg##*:}.json" ]] || {
      echo "ERROR: $target has no compiled artifact. Run: (cd $VENDOR/noir-projects && ./bootstrap.sh $dir)" >&2
      exit 1
    }
    mkdir -p "$WORKDIR/noir-projects/$dir"
    rsync -a "$target" "$WORKDIR/noir-projects/$dir/"
  done
  # oxide-client's refund-proof re-export pulls in these checked-in stub artifacts too, even though
  # the resolver never exercises the frozen-archive refund path.
  rsync -a "$VENDOR/noir-projects/frozen_deposits_refund" "$VENDOR/noir-projects/frozen_notes_refund" \
    "$VENDOR/noir-projects/unprocessed_deposit_refund" "$WORKDIR/noir-projects/"
  (cd "$WORKDIR/yarn-project" && yarn install --immutable && yarn workspaces foreach -Rpt --from @oxide/resolver-service run build)
  echo "$VENDOR_SHA" > "$STAMP"
fi
[[ "$BUILD_ONLY" == "1" ]] && exit 0

mkdir -p "$SERVICE_DIR/${OXIDE_RESOLVER_DATA_DIR:-data/sandbox-resolver}"
cd "$SERVICE_DIR"
exec node "$WORKDIR/yarn-project/resolver-service/dest/main.js"
