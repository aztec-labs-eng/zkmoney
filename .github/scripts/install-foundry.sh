#!/usr/bin/env bash
# Install the pinned Foundry release, skipping the download when the gantry AMI
# already baked the same release in. The Aztec installer shells out to forge/anvil, so
# this has to land before it. The pin is the forge the pinned Aztec toolchain ships, which
# packages/l1-contracts/solidity/foundry.toml needs.
#
# Usage: install-foundry.sh

set -euo pipefail

: "${GITHUB_PATH:?GITHUB_PATH not set — run inside GitHub Actions}"

FOUNDRY_VERSION=1.8.5
FOUNDRY_SHA256=6c66ffcc55fa4249197721baa3098bc208014ea1d8aa04b2ed50ac6bccffb226
FOUNDRY_BIN=/opt/foundry/bin

if [ -x "${FOUNDRY_BIN}/forge" ] && [ -x "${FOUNDRY_BIN}/cast" ] && [ -x "${FOUNDRY_BIN}/anvil" ] &&
  "${FOUNDRY_BIN}/forge" --version | grep -qx "forge Version: ${FOUNDRY_VERSION}"; then
  echo "::notice::using baked Foundry ${FOUNDRY_VERSION} from ${FOUNDRY_BIN}"
else
  archive="$(mktemp "${RUNNER_TEMP:-/tmp}/foundry.XXXXXX")"
  trap 'rm -f "${archive}"' EXIT
  curl --fail --silent --show-error --location \
    --retry 5 --retry-delay 2 --retry-all-errors \
    "https://github.com/foundry-rs/foundry/releases/download/v${FOUNDRY_VERSION}/foundry_v${FOUNDRY_VERSION}_linux_amd64.tar.gz" \
    -o "${archive}"
  echo "${FOUNDRY_SHA256}  ${archive}" | sha256sum --check --quiet -
  sudo mkdir -p "${FOUNDRY_BIN}"
  sudo tar -xzf "${archive}" -C "${FOUNDRY_BIN}"
fi

echo "${FOUNDRY_BIN}" >> "${GITHUB_PATH}"
"${FOUNDRY_BIN}/forge" --version
"${FOUNDRY_BIN}/cast" --version
"${FOUNDRY_BIN}/anvil" --version
