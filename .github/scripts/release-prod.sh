#!/usr/bin/env bash
# Create an immutable release tag at the commit that received production approval: COMMIT when the
# operator named one, otherwise the tip next had when the release was dispatched.
# VALIDATE_ONLY=true runs every check but writes nothing, so a bad version, a stale commit or an
# already-released version fails before the release gate spends a reviewer approval.

set -euo pipefail

if [[ ! "${VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::version must be bare semver with no prefix (e.g. 1.2.0)"
  exit 1
fi
case "${RELEASE_MODE:-full}" in
  full) V_TAG="v${VERSION}" ;;
  desired) V_TAG="v${VERSION}-desired" ;;
  *) echo "::error::RELEASE_MODE must be full or desired"; exit 1 ;;
esac

# A commit, not a ref: "release this branch" is ambiguous once the branch moves.
if [ -n "${COMMIT:-}" ] && [[ ! "${COMMIT}" =~ ^[0-9a-fA-F]{7,40}$ ]]; then
  echo "::error::commit must be a 7-40 character hex sha, got: ${COMMIT}"
  exit 1
fi

case "${VALIDATE_ONLY:-false}" in
  true | false) ;;
  *)
    echo "::error::VALIDATE_ONLY must be true or false"
    exit 1
    ;;
esac

: "${EXPECTED_NEXT_SHA:?EXPECTED_NEXT_SHA must be set}"

git fetch --no-tags origin "+refs/heads/next:refs/remotes/origin/next"

# Still on next, rather than still next's TIP: the approval names one commit, and demanding it also
# be the tip fails every release that next outran during the approval wait.
TARGET_SHA=$(git rev-parse --verify --quiet "${COMMIT:-${EXPECTED_NEXT_SHA}}^{commit}") || {
  echo "::error::cannot resolve ${COMMIT:-${EXPECTED_NEXT_SHA}} to a commit"
  exit 1
}

if ! git merge-base --is-ancestor "${TARGET_SHA}" refs/remotes/origin/next; then
  echo "::error::${TARGET_SHA} is not on next — never merged, or next was rewritten"
  exit 1
fi

# A tag push runs the workflows in the TAGGED commit's tree. Tag a commit from before that file
# landed and Release Prod goes green, the tag is immutable, and nothing deploys.
git cat-file -e "${TARGET_SHA}:.github/workflows/deploy-prod-release.yml" 2>/dev/null || {
  echo "::error::${TARGET_SHA} has no .github/workflows/deploy-prod-release.yml"
  echo "Tagging it would create the tag and start no deployment. Choose a later commit."
  exit 1
}

if [ "${RELEASE_MODE:-full}" = desired ]; then
  git cat-file -e "${TARGET_SHA}:.github/workflows/deploy-canonical-production.yml" || exit 1
fi

echo "${V_TAG} -> ${TARGET_SHA} (next tip: $(git rev-parse refs/remotes/origin/next))"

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

if [ "${VALIDATE_ONLY:-false}" = true ]; then
  echo "::notice::${V_TAG} at ${TARGET_SHA} is releasable; no tag created."
  exit 0
fi

git config user.name "release-bot[bot]"
git config user.email "release-bot[bot]@users.noreply.github.com"
git tag -a "${V_TAG}" "${TARGET_SHA}" -m "Release ${V_TAG}"

# The App-token push is what bypasses the tag-creation ruleset.
git push origin "refs/tags/${V_TAG}:refs/tags/${V_TAG}"
