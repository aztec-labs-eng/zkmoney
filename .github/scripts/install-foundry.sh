#!/usr/bin/env bash
# install-foundry.sh — Install a pinned Foundry nightly to /opt/foundry/bin.
#
# Idempotent: skips the download if forge already exists at /opt/foundry/bin/forge
# (the baked-in path on gantry AMIs). Falls back to a fresh download on hosted runners.
#
# The pinned nightly is the same tag used across the deploy workflows:
#   nightly-99634144b6c9371982dcfc551a7975c5dbf9fad8
#
# Usage (from a workflow step):
#   - run: .github/scripts/install-foundry.sh
#
# Outputs (via GITHUB_PATH):
#   Appends /opt/foundry/bin to PATH

set -euo pipefail

: "${GITHUB_PATH:?GITHUB_PATH not set — run inside GitHub Actions}"

FOUNDRY_TAG="${FOUNDRY_TAG:-nightly-99634144b6c9371982dcfc551a7975c5dbf9fad8}"
FOUNDRY_BIN=/opt/foundry/bin

if [ -x "${FOUNDRY_BIN}/forge" ]; then
  echo "::notice::Foundry already present at ${FOUNDRY_BIN}/forge — skipping download"
  echo "${FOUNDRY_BIN}" >> "${GITHUB_PATH}"
  "${FOUNDRY_BIN}/forge" --version
  exit 0
fi

echo "Installing Foundry ${FOUNDRY_TAG}..."
curl -fsSL \
  "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_TAG}/foundry_nightly_linux_amd64.tar.gz" \
  -o /tmp/foundry.tar.gz

sudo mkdir -p "${FOUNDRY_BIN}"
sudo tar -xzf /tmp/foundry.tar.gz -C "${FOUNDRY_BIN}"
rm /tmp/foundry.tar.gz

echo "${FOUNDRY_BIN}" >> "${GITHUB_PATH}"
"${FOUNDRY_BIN}/forge" --version
echo "Foundry installed at ${FOUNDRY_BIN}"
