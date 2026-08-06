#!/usr/bin/env bash
# install-aztec.sh — Idempotent Aztec toolchain install at a pinned version.
#
# Skips the full installer if the requested version is already present.
# Handles both baked-AMI runners (gantry) where aztec-up exists, and fresh
# hosted runners where a full curl install is needed.
#
# MUST be called before add-aztec-to-path.sh (or manually add to PATH).
#
# Usage:
#   AZTEC_VERSION=5.1.0 .github/scripts/install-aztec.sh
#
# Required env:
#   AZTEC_VERSION — semver string matching the aztec release tag

set -euo pipefail

: "${AZTEC_VERSION:?AZTEC_VERSION must be set}"

baked="$(basename "$(readlink -f "${HOME}/.aztec/current" 2>/dev/null)" 2>/dev/null || true)"

if [ "${baked}" = "${AZTEC_VERSION}" ]; then
  echo "::notice::aztec ${AZTEC_VERSION} already installed (baked AMI or prior cache)"
  exit 0
fi

if [ -x "${HOME}/.aztec/bin/aztec-up" ]; then
  echo "::warning::runner has aztec ${baked:-none}, repo pins ${AZTEC_VERSION} — upgrading via aztec-up. Rebake with gantry images/build-aztec.sh ${AZTEC_VERSION}"
  "${HOME}/.aztec/bin/aztec-up" install "${AZTEC_VERSION}"
  exit 0
fi

echo "Installing aztec ${AZTEC_VERSION} via installer script..."
VERSION="${AZTEC_VERSION}" bash -i <(curl -sL "https://install.aztec.network/${AZTEC_VERSION}")
echo "aztec ${AZTEC_VERSION} installed"
