#!/usr/bin/env bash
# Create an immutable release tag at the commit that received production approval: COMMIT when the
# operator named one, otherwise the tip main had when the release was dispatched.
# VALIDATE_ONLY=true checks the request and exports the commit and JSON inputs without creating a tag.

set -euo pipefail

semver='^([0-9]+)\.([0-9]+)\.[0-9]+$'
# The relayer's own version, in the forms release-oxide-relayer.yml publishes.
[ "${RELEASE_TYPE:-App}" = Relayer ] && semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$'
if [[ ! "${VERSION:-}" =~ $semver ]]; then
  echo "::error::version must be bare semver with no prefix (e.g. 1.2.0), or X.Y.Z-rc.N for Relayer"
  exit 1
fi
LINE="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}"
V_TAG="v${VERSION}"
request=""
tag_workflow=deploy-prod-release.yml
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
  Relayer) V_TAG="relayer/${V_TAG}" tag_workflow=release-oxide-relayer.yml ;;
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

git fetch --no-tags origin "+refs/heads/main:refs/remotes/origin/main" \
  "+refs/heads/release/relayer-*:refs/remotes/origin/release/relayer-*"

# Still on main, rather than still main's TIP: the approval names one commit, and demanding it also
# be the tip fails every release that main outran during the approval wait.
TARGET_SHA=$(git rev-parse --verify --quiet "${COMMIT:-${EXPECTED_MAIN_SHA}}^{commit}") || {
  echo "::error::cannot resolve ${COMMIT:-${EXPECTED_MAIN_SHA}} to a commit"
  exit 1
}

# A relayer release of an older line comes from its release branch, as release-oxide-relayer.yml requires.
on_branch() { git merge-base --is-ancestor "${TARGET_SHA}" "refs/remotes/origin/$1" 2>/dev/null; }
if ! on_branch main && ! { [ "${RELEASE_TYPE:-App}" = Relayer ] && on_branch "release/relayer-${LINE}.x"; }; then
  echo "::error::${TARGET_SHA} is not on main (or release/relayer-${LINE}.x for Relayer)"
  exit 1
fi

# A tag push runs the workflows in the TAGGED commit's tree. Tag a commit from before that file
# landed and Release Prod goes green, the tag is immutable, and nothing deploys.
git cat-file -e "${TARGET_SHA}:.github/workflows/${tag_workflow}" 2>/dev/null || {
  echo "::error::${TARGET_SHA} has no .github/workflows/${tag_workflow}"
  echo "Tagging it would create the tag and start no deployment. Choose a later commit."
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

# A stable relayer version must be newer than every stable release of its X.Y line.
if [ "${RELEASE_TYPE:-App}" = Relayer ] && [[ $VERSION != *-* ]]; then
  tags=$(git ls-remote --tags --refs origin "refs/tags/relayer/v${LINE}.*")
  newest=$(sed -n "s|.*/v\(${LINE//./\\.}\.[0-9][0-9]*\)$|\1|p" <<< "$tags" | sort -V | tail -n 1)
  if [ -n "$newest" ] && [ "$(printf '%s\n' "$VERSION" "$newest" | sort -V | head -n 1)" = "$VERSION" ]; then
    echo "::error::${VERSION} is not newer than relayer/v${newest}."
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
