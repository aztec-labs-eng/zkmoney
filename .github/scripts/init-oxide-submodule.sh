#!/usr/bin/env bash
# Fetch the private oxide submodule with a PAT, and emit OXIDE_SHA for the
# cache keys that pin against the vendored tree.
#
# Usage: OXIDE_PAT=<token> init-oxide-submodule.sh

set -euo pipefail

: "${OXIDE_PAT:?OXIDE_PAT must be set}"
: "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"

# Runners have no SSH key: rewrite the SSH form (.gitmodules) to HTTPS and send the PAT as a
# header. A PAT inside the URL is dropped by git on a libcurl with the CVE-2026-94266 fix, which
# reports the effective URL without credentials, so git reads it as a redirect and re-requests
# unauthenticated.
auth=$(printf 'x-access-token:%s' "${OXIDE_PAT}" | base64 | tr -d '\n')
git -c "url.https://github.com/aztec-labs-eng/.insteadOf=git@github.com:aztec-labs-eng/" \
    -c "http.https://github.com/aztec-labs-eng/.extraheader=AUTHORIZATION: basic ${auth}" \
    submodule update --init --recursive vendor/oxide

echo "OXIDE_SHA=$(git -C vendor/oxide rev-parse HEAD)" >> "${GITHUB_ENV}"
