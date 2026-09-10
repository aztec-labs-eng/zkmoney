#!/usr/bin/env bash
# Fast-forward main to the dispatched tip of next and create its immutable release tag atomically.
# The atomic push prevents main advancing without its tag, or a tag existing for an unpromoted commit.

set -euo pipefail

: "${VERSION:?VERSION must be set}"
: "${EXPECTED_NEXT_SHA:?EXPECTED_NEXT_SHA must be set}"

if [[ ! "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::version must be bare semver with no prefix (e.g. 1.2.0)"
  exit 1
fi

V_TAG="v${VERSION}"

git fetch --no-tags origin \
  "+refs/heads/next:refs/remotes/origin/next" \
  "+refs/heads/main:refs/remotes/origin/main"

NEXT_TIP=$(git rev-parse refs/remotes/origin/next)
MAIN_TIP=$(git rev-parse refs/remotes/origin/main)

if [ "${NEXT_TIP}" != "${EXPECTED_NEXT_SHA}" ]; then
  echo "::error::next advanced after this release was dispatched"
  echo "Dispatched: ${EXPECTED_NEXT_SHA}"
  echo "Current:    ${NEXT_TIP}"
  echo "Run Release Prod again so the approval names the commit being promoted."
  exit 1
fi

if ! git merge-base --is-ancestor "${MAIN_TIP}" "${NEXT_TIP}"; then
  echo "::error::main cannot fast-forward to next's tip (${NEXT_TIP}) — main has diverged"
  echo "Commits on main not on next:"
  git log --oneline "${NEXT_TIP}..${MAIN_TIP}" || true
  echo "Heal with a manual admin reset by a main-ruleset bypasser, then re-run."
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

# The App-token push is what bypasses the main and tag rulesets.
git push --atomic origin \
  "${NEXT_TIP}:refs/heads/main" \
  "refs/tags/${V_TAG}:refs/tags/${V_TAG}"
