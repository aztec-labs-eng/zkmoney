#!/usr/bin/env bash
# setup-pnpm.sh — Enable Corepack and emit the pnpm store path to GITHUB_ENV.
#
# Must be called AFTER pnpm/action-setup (or pnpm is already on PATH).
# Emits STORE_PATH to GITHUB_ENV so the calling workflow can pass it to
# actions/cache without a separate "Get pnpm store directory" step.
#
# Usage (from a workflow step):
#   - run: .github/scripts/setup-pnpm.sh
#
# Outputs (via GITHUB_ENV):
#   STORE_PATH — absolute path to the pnpm content-addressable store

set -euo pipefail

corepack enable

STORE_PATH="$(pnpm store path --silent)"
echo "STORE_PATH=${STORE_PATH}" >> "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"
echo "pnpm store path: ${STORE_PATH}"
