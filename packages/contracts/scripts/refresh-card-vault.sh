#!/usr/bin/env bash
# Refreshes the Card Vault artifact from a checkout of the Card System repo (zkmoney-card).
#
#   packages/contracts/scripts/refresh-card-vault.sh <card-repo>/contracts/target
#
# It copies `vault-Vault.json` to `src/artifacts/card/` with the debug sources emptied (`file_map` and each
# function's `debug_symbols`), which the wallet never reads. The loader needs the keys, so they stay empty. Compile the Vault in the Card System repo
# first (`aztec compile` in its `contracts/`). A new class ID changes every Vault address, so a
# release that changes the Vault adds a new entry to the wallet's list of Vault versions
# (`packages/web-wallet/src/ui/card/vaultVersions.ts`) and keeps the old artifact.
set -euo pipefail
src=${1:?usage: refresh-card-vault.sh <card-repo>/contracts/target}
out="$(cd "$(dirname "$0")/.." && pwd)/src/artifacts/card/vault-Vault.json"
node -e '
const fs = require("node:fs")
const [from, to] = process.argv.slice(1)
const artifact = JSON.parse(fs.readFileSync(from, "utf8"))
artifact.file_map = {}
for (const fn of artifact.functions) fn.debug_symbols = ""
fs.writeFileSync(to, JSON.stringify(artifact))
' "$src/vault-Vault.json" "$out"
ls -l "$out"
