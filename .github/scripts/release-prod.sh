#!/usr/bin/env bash
# Fast-forward main to the dispatched tip of next, normally creating its immutable release tag in
# the same atomic push. PROMOTE_ONLY=true advances main without creating a tag.

set -euo pipefail

: "${EXPECTED_NEXT_SHA:?EXPECTED_NEXT_SHA must be set}"

PROMOTE_ONLY=${PROMOTE_ONLY:-false}

case "${PROMOTE_ONLY}" in
  true)
    if [ -n "${VERSION:-}" ]; then
      echo "::error::version must be blank when PROMOTE_ONLY=true"
      exit 1
    fi
    ;;
  false)
    if [[ ! "${VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      echo "::error::version must be bare semver with no prefix (e.g. 1.2.0)"
      exit 1
    fi
    V_TAG="v${VERSION}"
    ;;
  *)
    echo "::error::PROMOTE_ONLY must be true or false"
    exit 1
    ;;
esac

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

if [ "${PROMOTE_ONLY}" = true ]; then
  git push origin "${NEXT_TIP}:refs/heads/main"
  exit 0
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
