#!/usr/bin/env bash
# Copies the checkout's tracked files, the oxide and aztec-relay submodules included, into a new directory and prints
# its path. Every image build reads this copy, taken before anything regenerates files in place.
#
# Usage: freeze_image_context.sh   (from the repository root)

set -euo pipefail

git submodule update --init --recursive vendor/oxide >&2
git submodule update --init vendor/aztec-relay >&2
context="$(mktemp -d)"
git ls-files -z --recurse-submodules | tar --null -T - -cf - | tar -xf - -C "${context}"
echo "${context}"
