#!/usr/bin/env bash
# Create an immutable release tag at the commit that received production approval: COMMIT when the
# operator named one, otherwise the tip main had when the release was dispatched.
# VALIDATE_ONLY=true checks the request and exports the commit and JSON inputs without creating a tag.

set -euo pipefail

RELAYER_LINE=""
if [ "${RELEASE_TYPE:-App}" = Relayer ]; then
  # The relayer's own version, in the forms release-oxide-relayer.yml publishes.
  if [[ ! "${VERSION:-}" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$ ]]; then
    echo "::error::Relayer version must be X.Y.Z or X.Y.Z-rc.N with no prefix (e.g. 4.0.1)"
    exit 1
  fi
  RELAYER_LINE="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}"
elif [[ ! "${VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::version must be bare semver with no prefix (e.g. 1.2.0)"
  exit 1
fi
V_TAG="v${VERSION}"
request=""
# The workflow the tag push starts, which runs from the tagged commit's tree.
TAG_WORKFLOW=.github/workflows/deploy-prod-release.yml
case "${RELEASE_TYPE:-App}" in
  App) ;;
  "App Bootstrap") V_TAG+="-bootstrap" ;;
  Periphery)
    V_TAG="periphery-${V_TAG}"
    request=$(jq -ces '
      if length == 1 and (.[0] | type == "object") then .[0]
      else error("Periphery inputs must be one JSON object") end
    ' <<< "${PERIPHERY_INPUTS:-}")
    ;;
  Relayer)
    V_TAG="relayer/${V_TAG}"
    TAG_WORKFLOW=.github/workflows/release-oxide-relayer.yml
    ;;
  *) echo "::error::Invalid release type"; exit 1 ;;
esac
if [[ -z $request && -n ${PERIPHERY_INPUTS:-} ]]; then
  echo "::error::Select Periphery to use Periphery inputs."
  exit 1
fi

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

: "${EXPECTED_MAIN_SHA:?EXPECTED_MAIN_SHA must be set}"

refspecs=("+refs/heads/main:refs/remotes/origin/main")
# release-oxide-relayer.yml publishes a commit on main or on the release branch of its X.Y line.
RELEASE_BRANCH=""
if [ -n "${RELAYER_LINE}" ] &&
  git ls-remote --exit-code origin "refs/heads/release/relayer-${RELAYER_LINE}.x" >/dev/null; then
  RELEASE_BRANCH="release/relayer-${RELAYER_LINE}.x"
  refspecs+=("+refs/heads/${RELEASE_BRANCH}:refs/remotes/origin/${RELEASE_BRANCH}")
fi
git fetch --no-tags origin "${refspecs[@]}"

# Still on main, rather than still main's TIP: the approval names one commit, and demanding it also
# be the tip fails every release that main outran during the approval wait.
TARGET_SHA=$(git rev-parse --verify --quiet "${COMMIT:-${EXPECTED_MAIN_SHA}}^{commit}") || {
  echo "::error::cannot resolve ${COMMIT:-${EXPECTED_MAIN_SHA}} to a commit"
  exit 1
}

if git merge-base --is-ancestor "${TARGET_SHA}" refs/remotes/origin/main; then
  :
elif [ -n "${RELEASE_BRANCH}" ] &&
  git merge-base --is-ancestor "${TARGET_SHA}" "refs/remotes/origin/${RELEASE_BRANCH}"; then
  :
elif [ -n "${RELAYER_LINE}" ]; then
  echo "::error::${TARGET_SHA} is on neither main nor release/relayer-${RELAYER_LINE}.x"
  exit 1
else
  echo "::error::${TARGET_SHA} is not on main — never merged, or main was rewritten"
  exit 1
fi

# A tag push runs the workflows in the TAGGED commit's tree. Tag a commit from before that file
# landed and Release Prod goes green, the tag is immutable, and nothing runs.
git cat-file -e "${TARGET_SHA}:${TAG_WORKFLOW}" 2>/dev/null || {
  echo "::error::${TARGET_SHA} has no ${TAG_WORKFLOW}"
  echo "Tagging it would create the tag and start nothing. Choose a later commit."
  exit 1
}

if [[ -n $request ]]; then
  workflow=$(git show "${TARGET_SHA}:.github/workflows/deploy-prod-release.yml")
  [[ $workflow == *'periphery-v[0-9]+'* ]] || {
    echo "::error::${TARGET_SHA} cannot deploy a periphery tag. Choose a later commit."
    exit 1
  }
fi

echo "${V_TAG} -> ${TARGET_SHA} (main tip: $(git rev-parse refs/remotes/origin/main))"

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

# A stable relayer release must be newer than every stable release of its X.Y line, so that the
# line's X.Y image tag moves to it.
if [ -n "${RELAYER_LINE}" ] && [[ $VERSION != *-* ]]; then
  relayer_tags=$(git ls-remote --tags --refs origin "refs/tags/relayer/v*")
  newest=$(sed -n "s|^.*refs/tags/relayer/v\(${RELAYER_LINE//./\\.}\.[0-9][0-9]*\)$|\1|p" <<< "$relayer_tags" |
    sort -V | tail -n 1)
  if [ -n "$newest" ] && [ "$(printf '%s\n' "$VERSION" "$newest" | sort -V | head -n 1)" = "$VERSION" ]; then
    echo "::error::${VERSION} is not newer than relayer/v${newest}, the newest stable ${RELAYER_LINE}.x release."
    exit 1
  fi
fi

if [ "${VALIDATE_ONLY:-false}" = true ]; then
  printf 'commit=%s\nperiphery_inputs=%s\n' "$TARGET_SHA" "$request" >> "$GITHUB_OUTPUT"
  echo "::notice::${V_TAG} at ${TARGET_SHA} is releasable; no tag created."
  exit 0
fi

git config user.name "release-bot[bot]"
git config user.email "release-bot[bot]@users.noreply.github.com"
git tag -a "${V_TAG}" "${TARGET_SHA}" -m "${request:-Release ${V_TAG}}"

# The App-token push is what bypasses the tag-creation ruleset.
git push origin "refs/tags/${V_TAG}:refs/tags/${V_TAG}"
