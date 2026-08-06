#!/usr/bin/env bash
# init-oxide-submodule.sh — PAT-authenticated oxide submodule init.
#
# Rewrites the aztec-labs-eng GitHub URL to use the OXIDE_PAT so the
# private submodule can be fetched on any runner. Also emits OXIDE_SHA
# to GITHUB_ENV for cache key use.
#
# Usage (from a workflow step):
#   - env:
#       OXIDE_PAT: ${{ secrets.OXIDE_SUBMODULE_PAT }}
#     run: .github/scripts/init-oxide-submodule.sh
#
# Required env:
#   OXIDE_PAT — GitHub personal access token with read access to
#               aztec-labs-eng private repos
#
# Outputs (via GITHUB_ENV):
#   OXIDE_SHA — the HEAD commit SHA of vendor/oxide after init

set -euo pipefail

: "${OXIDE_PAT:?OXIDE_PAT must be set}"
: "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"

git -c "url.https://${OXIDE_PAT}@github.com/aztec-labs-eng/.insteadOf=https://github.com/aztec-labs-eng/" \
    submodule update --init --recursive vendor/oxide

OXIDE_SHA="$(git -C vendor/oxide rev-parse HEAD)"
echo "OXIDE_SHA=${OXIDE_SHA}" >> "${GITHUB_ENV}"
echo "oxide submodule initialised at ${OXIDE_SHA}"
