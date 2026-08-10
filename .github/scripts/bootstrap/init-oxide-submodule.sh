#!/usr/bin/env bash
# Fetch the private oxide submodule through a PAT-rewritten remote, and emit
# OXIDE_SHA for the cache keys that pin against the vendored tree.
#
# Usage: OXIDE_PAT=<token> init-oxide-submodule.sh

set -euo pipefail

: "${OXIDE_PAT:?OXIDE_PAT must be set}"
: "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"

# Runners have no SSH key: rewrite both the SSH form (.gitmodules) and the
# HTTPS form to a PAT-authenticated HTTPS remote.
git -c "url.https://${OXIDE_PAT}@github.com/aztec-labs-eng/.insteadOf=git@github.com:aztec-labs-eng/" \
    -c "url.https://${OXIDE_PAT}@github.com/aztec-labs-eng/.insteadOf=https://github.com/aztec-labs-eng/" \
    submodule update --init --recursive vendor/oxide

echo "OXIDE_SHA=$(git -C vendor/oxide rev-parse HEAD)" >> "${GITHUB_ENV}"
