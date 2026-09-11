#!/usr/bin/env bash
# Create an immutable release tag at the exact tip of next that received production approval.
# VALIDATE_ONLY=true performs the shared input validation without reading or writing the remote.

set -euo pipefail

if [[ ! "${VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::version must be bare semver with no prefix (e.g. 1.2.0)"
  exit 1
fi
V_TAG="v${VERSION}"

case "${VALIDATE_ONLY:-false}" in
  true) exit 0 ;;
  false) ;;
  *)
    echo "::error::VALIDATE_ONLY must be true or false"
    exit 1
    ;;
esac

: "${EXPECTED_NEXT_SHA:?EXPECTED_NEXT_SHA must be set}"

git fetch --no-tags origin "+refs/heads/next:refs/remotes/origin/next"

NEXT_TIP=$(git rev-parse refs/remotes/origin/next)

if [ "${NEXT_TIP}" != "${EXPECTED_NEXT_SHA}" ]; then
  echo "::error::next advanced after this release was dispatched"
  echo "Dispatched: ${EXPECTED_NEXT_SHA}"
  echo "Current:    ${NEXT_TIP}"
  echo "Run Release Prod again so the approval names the commit being promoted."
  exit 1
fi

if git ls-remote --exit-code --tags origin "refs/tags/${V_TAG}" >/dev/null; then
  echo "::error::Tag ${V_TAG} already exists. Release tags are immutable; choose another version."
  exit 1
else
  STATUS=$?
  if [ "${STATUS}" -ne 2 ]; then
    echo "::error::Could not check whether ${V_TAG} exists (git ls-remote exited ${STATUS})."
    exit "${STATUS}"
  fi
fi

git config user.name "release-bot[bot]"
git config user.email "release-bot[bot]@users.noreply.github.com"
git tag -a "${V_TAG}" "${NEXT_TIP}" -m "Release ${V_TAG}"

# The App-token push is what bypasses the tag-creation ruleset.
git push origin "refs/tags/${V_TAG}:refs/tags/${V_TAG}"
