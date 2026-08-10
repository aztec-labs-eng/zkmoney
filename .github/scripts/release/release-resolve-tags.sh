#!/usr/bin/env bash
# Resolve the rc/v tag pair for a release. The rc tag must already exist (it is what staging
# validated) and the v tag must not, because tags are immutable.
#
# Usage: VERSION=X.Y.Z release-resolve-tags.sh

set -euo pipefail

: "${VERSION:?VERSION must be set}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

RC_TAG="rc-${VERSION}"
V_TAG="v${VERSION}"

if ! git fetch origin "refs/tags/${RC_TAG}:refs/tags/${RC_TAG}"; then
  echo "::error::${RC_TAG} does not exist — cut it and validate on staging first."
  exit 1
fi

if git ls-remote --exit-code --tags origin "refs/tags/${V_TAG}" >/dev/null; then
  echo "::error::${V_TAG} already exists — tags are immutable; cut the next patch version."
  exit 1
fi

{
  echo "rc_tag=${RC_TAG}"
  echo "v_tag=${V_TAG}"
  echo "rc_commit=$(git rev-parse "${RC_TAG}^{commit}")"
} >> "${GITHUB_OUTPUT}"
