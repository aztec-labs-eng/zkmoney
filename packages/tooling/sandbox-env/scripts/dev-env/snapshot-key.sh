#!/usr/bin/env bash
# Prints the key of a sandbox snapshot (SANDBOX_SNAPSHOT_SAVE): a hash of every input the Oxide and
# Obsidion deploys read. A checkout restores only a snapshot saved under its own key.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
cd "$ROOT"
AZTEC_VERSION="${AZTEC_VERSION:-$(node -p "require('./packages/tooling/sandbox-env/package.json').dependencies['@aztec-labs/aztec.js'].replace(/^v/, '')")}"
# The deploys' package closure (packages/tooling/sandbox-env and l2-contracts-deployer), without
# tests.
SOURCES=(
  pnpm-lock.yaml
  packages/core
  packages/contracts
  packages/sdk
  packages/service-runtime
  packages/oxide-build
  packages/tooling/l2-contracts-deployer
  packages/tooling/sandbox-env
)
{
  echo "sandbox-snapshot-v1 aztec=$AZTEC_VERSION"
  anvil --version | head -1
  echo "fees=${SANDBOX_ANVIL_DETERMINISTIC_FEES:-0} dai-only=${SANDBOX_DAI_ONLY:-0}"
  git -C vendor/oxide rev-parse HEAD
  git ls-files -z -- "${SOURCES[@]}" ':(exclude)**/test/**' ':(exclude)**/*.test.ts' | xargs -0 sha256sum
  # Build output, not sources: the compiled artifacts are what the deploys publish.
  find packages/contracts/src/artifacts/target -type f -print0 | sort -z | xargs -0 sha256sum
} | sha256sum | cut -c1-32
