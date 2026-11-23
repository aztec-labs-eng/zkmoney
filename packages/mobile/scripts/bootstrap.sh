#!/usr/bin/env bash
# Builds the app and installs a release build on the connected iPhone.
# The network's settings come from packages/mobile/.env.local (packages/mobile/README.md).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
if [ ! -f packages/mobile/.env.local ]; then
  echo "No packages/mobile/.env.local. packages/mobile/README.md#sign-in-with-a-passkey lists its settings." >&2
  exit 1
fi

pnpm bootstrap build:mobile-engine-deps
# From the root: packages/mobile is its own pnpm workspace.
cd packages/mobile
pnpm install --frozen-lockfile
# expo run:ios takes an existing ios/ as it is, so regenerate it from app.config.ts. This also installs the pods.
# Without EXPO_NO_GIT_STATUS, prebuild stops to ask about uncommitted changes in the checkout.
EXPO_NO_GIT_STATUS=1 pnpm exec expo prebuild --platform ios
pnpm exec expo run:ios --configuration Release --device
