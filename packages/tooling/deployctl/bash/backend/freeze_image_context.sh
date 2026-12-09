#!/usr/bin/env bash
# Copies the checkout's tracked files, oxide submodule included, into a new directory and prints
# its path. Every image build reads this copy, taken before anything regenerates files in place.
#
# Usage: freeze_image_context.sh [--verify-vendor]   (from the repository root)

set -euo pipefail

require_vendor_pins() {
  local pins
  pins="$(git submodule status --recursive -- vendor/oxide)" &&
    [ -n "${pins}" ] && ! grep -q "${1}" <<< "${pins}" ||
    { echo "resolver image requires the pinned Oxide checkout" >&2; return 1; }
}

require_clean_vendor() {
  local pinned checked_out
  require_vendor_pins '^[^ ]' &&
    pinned="$(git rev-parse HEAD:vendor/oxide)" &&
    checked_out="$(git -C vendor/oxide rev-parse HEAD)" &&
    [ "${pinned}" = "${checked_out}" ] &&
    git -C vendor/oxide diff --quiet --ignore-submodules=untracked &&
    git -C vendor/oxide diff --cached --quiet --ignore-submodules=untracked &&
    git -C vendor/oxide submodule foreach --quiet --recursive \
      'git diff --quiet --ignore-submodules=untracked && git diff --cached --quiet --ignore-submodules=untracked' ||
    { echo "resolver image requires clean tracked files in Oxide and its submodules" >&2; return 1; }
}

if [ "${1:-}" = --verify-vendor ]; then
  require_vendor_pins '^[^ -]'
fi
git submodule update --init --recursive vendor/oxide >&2
if [ "${1:-}" = --verify-vendor ]; then
  require_clean_vendor
fi
context="$(mktemp -d)"
if ! git ls-files -z --recurse-submodules | tar --null -T - -cf - | tar -xf - -C "${context}" ||
  { [ "${1:-}" = --verify-vendor ] && ! require_clean_vendor; }; then
  rm -rf "${context}"
  exit 1
fi
echo "${context}"
