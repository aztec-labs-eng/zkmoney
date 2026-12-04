#!/usr/bin/env bash
# Compiles contracts/, the Solidity the sandbox deploys from this package, into contracts/out.
set -euo pipefail
if ! command -v forge > /dev/null; then
  echo "@obsidion/sandbox-env build: forge is not on PATH. Install Foundry; pnpm bootstrap puts it on PATH." >&2
  exit 1
fi
cd "$(dirname "$0")/../contracts"
forge build
