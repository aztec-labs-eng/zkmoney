#!/usr/bin/env bash
# Enable Corepack and emit STORE_PATH for actions/cache. Runs after pnpm reaches
# PATH via pnpm/action-setup.

set -euo pipefail

corepack enable

echo "STORE_PATH=$(pnpm store path --silent)" \
  >> "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"
