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

if [ ! -x "${FOUNDRY_BIN}/forge" ] || [ ! -x "${FOUNDRY_BIN}/cast" ] || [ ! -x "${FOUNDRY_BIN}/anvil" ]; then
  archive="$(mktemp "${RUNNER_TEMP:-/tmp}/foundry.XXXXXX")"
  trap 'rm -f "${archive}"' EXIT
  curl --fail --silent --show-error --location \
    --retry 5 --retry-delay 2 --retry-all-errors \
    "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_TAG}/foundry_nightly_linux_amd64.tar.gz" \
    -o "${archive}"
  sudo mkdir -p "${FOUNDRY_BIN}"
  sudo tar -xzf "${archive}" -C "${FOUNDRY_BIN}"
else
  echo "::notice::using baked Foundry from ${FOUNDRY_BIN}"
fi

echo "${FOUNDRY_BIN}" >> "${GITHUB_PATH}"
"${FOUNDRY_BIN}/forge" --version
"${FOUNDRY_BIN}/cast" --version
"${FOUNDRY_BIN}/anvil" --version
