#!/usr/bin/env bash
# Fetch the private oxide submodule with a PAT, and emit OXIDE_SHA for the
# cache keys that pin against the vendored tree. A job that builds the web
# wallet's dependencies also names vendor/zkmoney-card: the private card
# repository, with its own vendor/oxide. The script then emits CARD_SHA too.
#
# Usage: OXIDE_PAT=<token> init-oxide-submodule.sh [vendor/zkmoney-card]

set -euo pipefail

: "${OXIDE_PAT:?OXIDE_PAT must be set}"
: "${GITHUB_ENV:?GITHUB_ENV not set — run inside GitHub Actions}"

# Runners have no SSH key: rewrite the SSH form (.gitmodules) to HTTPS and send the PAT as a
# header. A PAT inside the URL is dropped by git on a libcurl with the CVE-2026-94266 fix, which
# reports the effective URL without credentials, so git reads it as a redirect and re-requests
# unauthenticated. The header goes in git's environment, not a -c argument: arguments are visible
# to every process on the machine (ps, pstree) and process monitors log them.
auth=$(printf 'x-access-token:%s' "${OXIDE_PAT}" | base64 | tr -d '\n')
echo "::add-mask::${auth}"
(
  export GIT_CONFIG_COUNT=2 \
    GIT_CONFIG_KEY_0=url.https://github.com/aztec-labs-eng/.insteadOf \
    GIT_CONFIG_VALUE_0=git@github.com:aztec-labs-eng/ \
    GIT_CONFIG_KEY_1=http.https://github.com/aztec-labs-eng/.extraheader \
    GIT_CONFIG_VALUE_1="AUTHORIZATION: basic ${auth}"
  git submodule update --init --recursive vendor/oxide "$@"
)

echo "OXIDE_SHA=$(git -C vendor/oxide rev-parse HEAD)" >> "${GITHUB_ENV}"
if [ -e vendor/zkmoney-card/.git ]; then
  echo "CARD_SHA=$(git -C vendor/zkmoney-card rev-parse HEAD)" >> "${GITHUB_ENV}"
fi
