#!/usr/bin/env bash
# Create the release-candidate tag staging deploys from. Refuses to move an existing tag.
#
# Usage: VERSION=X.Y.Z release-tag-rc.sh

set -euo pipefail

: "${VERSION:?VERSION must be set}"

RC_TAG="rc-${VERSION}"

if git ls-remote --exit-code --tags origin "refs/tags/${RC_TAG}" >/dev/null; then
  echo "::error::Tag ${RC_TAG} already exists."
  exit 1
fi

git config user.name "release-bot[bot]"
git config user.email "release-bot[bot]@users.noreply.github.com"

echo "Creating tag ${RC_TAG}..."
git tag -a "${RC_TAG}" -m "Release candidate ${RC_TAG}"

# The App-token push is what bypasses the tag ruleset.
git push origin "${RC_TAG}"
