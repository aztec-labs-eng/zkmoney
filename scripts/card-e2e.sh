#!/usr/bin/env bash
# Runs the headless card end-to-end script of the sdk. See packages/sdk/scripts/card-e2e.ts for the environment.
# It needs a running local Aztec network and Card System, and a harness module (CARD_E2E_HARNESS).
set -euo pipefail
cd "$(dirname "$0")/../packages/sdk"
exec timeout "${CARD_E2E_TIMEOUT:-1800}" pnpm exec tsx --conditions=source scripts/card-e2e.ts
