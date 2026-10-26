#!/usr/bin/env bash
# Install the pinned Aztec toolchain, skipping the work when the runner AMI already
# carries it. A version mismatch warns rather than fails: an AZTEC_VERSION bump has
# to be able to deploy before the AMI is rebaked.
#
# Usage: AZTEC_VERSION=6.0.0 install-aztec.sh

set -euo pipefail

: "${AZTEC_VERSION:?AZTEC_VERSION must be set}"

# ~/.aztec/current symlinks to versions/<version>, so its basename is what's installed.
baked="$(basename "$(readlink -f "${HOME}/.aztec/current" 2>/dev/null)" 2>/dev/null || true)"

if [ "${baked}" = "${AZTEC_VERSION}" ]; then
  echo "::notice::aztec ${AZTEC_VERSION} already installed"
  exit 0
fi

# The AMI can bake several versions so branches on different pins all skip the install.
if [ -d "${HOME}/.aztec/versions/${AZTEC_VERSION}" ]; then
  echo "::notice::aztec ${AZTEC_VERSION} already installed — switching from ${baked:-none}"
  "${HOME}/.aztec/bin/aztec-up" use "${AZTEC_VERSION}"
  exit 0
fi

if [ -x "${HOME}/.aztec/bin/aztec-up" ]; then
  echo "::warning::runner has aztec ${baked:-none}, repo pins ${AZTEC_VERSION} — installing. Rebake with gantry images/build-aztec.sh ${AZTEC_VERSION}"
  "${HOME}/.aztec/bin/aztec-up" install "${AZTEC_VERSION}"
  exit 0
fi

echo "::warning::no aztec toolchain on this runner — full install"
VERSION="${AZTEC_VERSION}" bash -i <(curl -sL "https://install.aztec.network/${AZTEC_VERSION}")
