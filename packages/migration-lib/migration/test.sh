#!/usr/bin/env bash
# Runs the inter-rollup migration tests on this checkout: every source in packages/migration-lib/migration/sources.json
# migrates to the destination, this checkout.
#
# Usage: packages/migration-lib/migration/test.sh [<source id>[,<source id>...]]
#
# Run `pnpm bootstrap` once before, and build Oxide's e2e harness (`pnpm --filter @obsidion/oxide-build
# build:e2e-harness`) and aztec-relay's relayer (`pnpm --filter @obsidion/aztec-relay-build build:relayer`), as
# packages/app-e2e/README.md says. The suite takes each pinned source artifact from
# ~/.cache/oxide-migration/<sha256>.tar.zst, or fetches it from the artifactBaseUrl of the source list, and checks its
# digest. The release is private, so an unauthenticated fetch fails. Download each artifact into the cache first:
#   gh release download migration-sources --repo aztec-labs-eng/oxide --pattern <file> \
#     --output ~/.cache/oxide-migration/<sha256>.tar.zst
# Logs of every process stay in $OXIDE_MIGRATION_LOG_DIR, by default a new directory under the system temp directory.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)

aztec_version=$(grep -m 1 '"update-versions":' "$root/package.json" | grep -o -- "--newVersion [0-9a-zA-Z.-]*" |
  awk '{print $2}' | sed 's/^v//')
# This checkout's toolchain, named explicitly, so the shell's `aztec-up use` cannot change which anvil and forge run.
toolchain="$HOME/.aztec/versions/$aztec_version/internal-bin"
for bin in anvil forge; do
  [ -x "$toolchain/$bin" ] || { echo "No $bin in $toolchain. Run: aztec-up install $aztec_version" >&2; exit 1; }
done
export ANVIL_BIN="$toolchain/anvil" FORGE_BIN="$toolchain/forge" PATH="$toolchain:$PATH"

if [ -n "${1:-}" ]; then
  export OXIDE_MIGRATION_SOURCES="$1"
fi
export OXIDE_MIGRATION_LOG_DIR="${OXIDE_MIGRATION_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/oxide-migration-XXXXXX")}"
echo "Logs of every process: $OXIDE_MIGRATION_LOG_DIR"

cd "$root"
exec pnpm --filter @obsidion/app-e2e test:migration
