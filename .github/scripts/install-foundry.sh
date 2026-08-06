#!/usr/bin/env bash
# Install the pinned Foundry nightly, skipping the download when the gantry AMI
# already baked it in. The Aztec installer shells out to forge/anvil, so this has to
# land before it.
#
# Usage: [FOUNDRY_TAG=nightly-…] install-foundry.sh

set -euo pipefail

: "${GITHUB_PATH:?GITHUB_PATH not set — run inside GitHub Actions}"

FOUNDRY_TAG="${FOUNDRY_TAG:-nightly-99634144b6c9371982dcfc551a7975c5dbf9fad8}"
FOUNDRY_BIN=/opt/foundry/bin

if [ ! -x "${FOUNDRY_BIN}/forge" ]; then
  curl -fsSL \
    "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_TAG}/foundry_nightly_linux_amd64.tar.gz" \
    -o /tmp/foundry.tar.gz
  sudo mkdir -p "${FOUNDRY_BIN}"
  sudo tar -xzf /tmp/foundry.tar.gz -C "${FOUNDRY_BIN}"
  rm /tmp/foundry.tar.gz
fi

echo "${FOUNDRY_BIN}" >> "${GITHUB_PATH}"
"${FOUNDRY_BIN}/forge" --version
