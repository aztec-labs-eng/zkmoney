#!/usr/bin/env bash
# Resolve BARRETENBERG_VERSION from the alpha_account Nargo.toml and export it, so build.sh
# skips its own parse and there is one source of truth.
#
# Nargo.toml carries several `tag =` entries, so this anchors on the aztec dep rather than
# the first match, and fails loudly instead of letting a bad parse collapse the cache key
# into a wide bucket.

set -euo pipefail

: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

NARGO=packages/contracts/contracts/alpha/alpha_account/Nargo.toml
if [ ! -f "${NARGO}" ]; then
  echo "::error::${NARGO} not found — contracts layout has shifted; update build.sh + workflow"
  exit 1
fi

# Requiring the tag inside the braces stops a commented-out prior tag from matching. Brace
# character classes keep this parsing under both BSD and GNU sed.
BBVER=$(sed -n '/^aztec[[:space:]]*=[[:space:]]*[{]/s/.*tag[[:space:]]*=[[:space:]]*"v\{0,1\}\([^"]*\)"[^}]*[}].*/\1/p' "${NARGO}")

if [ -z "${BBVER}" ] || ! grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.]+)*$' <<< "${BBVER}"; then
  echo "::error::Could not parse strict semver-ish BARRETENBERG_VERSION from ${NARGO} aztec dep (got '${BBVER}')"
  exit 1
fi

echo "Resolved BARRETENBERG_VERSION=${BBVER}"
echo "version=${BBVER}" >> "${GITHUB_OUTPUT}"
echo "BARRETENBERG_VERSION=${BBVER}" >> "${GITHUB_ENV:?GITHUB_ENV not set}"
