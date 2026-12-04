#!/usr/bin/env bash
# Decide whether a service's migration task has anything to do: exit 0 to run it, 1 to skip.
#
# The service's running task definition names the image it was built from, whose tag carries the
# source sha. Comparing that sha's migrations directory against the one being deployed answers the
# question directly — no ancestry needed, so a depth-1 fetch of the old commit is enough and a
# rollback reads the same as a roll forward.
#
# EVERY uncertain case exits 0. A skipped migration that was needed breaks the deploy behind it and
# leaves the schema behind the code; a redundant task costs about two minutes.
#
# Usage: check_migrations_pending.sh <cluster> <service> <new-image> <migrations-dir>

set -euo pipefail

CLUSTER="${1:?cluster argument required}"
SERVICE="${2:?service argument required}"
NEW_IMAGE="${3:?new-image argument required}"
MIGRATIONS_DIR="${4:?migrations-dir argument required}"

run_it() { echo "::notice::${SERVICE} migrations will run — $1"; exit 0; }

# <repo>:<service>-<full-sha>
sha_of() {
  local tag="${1##*:}" sha="${1##*-}"
  [ "${tag}" != "$1" ] || return 1
  [ "${#sha}" -eq 40 ] || return 1
  case "${sha}" in *[!0-9a-f]*) return 1 ;; esac
  echo "${sha}"
}

NEW_SHA="$(sha_of "${NEW_IMAGE}")" || run_it "cannot read a sha from the new image tag ${NEW_IMAGE}"

CURRENT_TD="$(aws ecs describe-services --cluster "${CLUSTER}" --services "${SERVICE}" \
  --query 'services[0].taskDefinition' --output text 2>/dev/null || true)"
[ -n "${CURRENT_TD}" ] && [ "${CURRENT_TD}" != None ] ||
  run_it "the service reports no task definition"

CURRENT_IMAGE="$(aws ecs describe-task-definition --task-definition "${CURRENT_TD}" \
  --query 'taskDefinition.containerDefinitions[0].image' --output text 2>/dev/null || true)"
OLD_SHA="$(sha_of "${CURRENT_IMAGE}")" ||
  run_it "cannot read a sha from the deployed image ${CURRENT_IMAGE:-<none>}"

[ "${OLD_SHA}" != "${NEW_SHA}" ] || run_it "re-deploying the same commit ${NEW_SHA}"

# CI checks out at depth 1, so the deployed commit is normally absent. Fetching it by sha needs no
# ref and no ancestry; a commit that has since been force-pushed away is an uncertain case.
# The retries are for the sibling service's roll, which runs concurrently in the same clone: git
# fails a contended lock immediately rather than waiting. Both services normally run the same sha,
# so once either fetch lands the other's cat-file hits without touching the network. 30s of ceiling
# against the ~125s redundant migration task that giving up buys.
have_old_commit() {
  for i in 1 2 3 4 5 6; do
    git cat-file -e "${OLD_SHA}^{commit}" 2>/dev/null && return 0
    git fetch --quiet --depth=1 origin "${OLD_SHA}" 2>/dev/null && return 0
    [ "${i}" = 6 ] || sleep 5
  done
  return 1
}
have_old_commit || run_it "the deployed commit ${OLD_SHA} is not fetchable"

[ -d "${MIGRATIONS_DIR}" ] || run_it "${MIGRATIONS_DIR} is missing from the deploying tree"

if git diff --quiet "${OLD_SHA}" -- "${MIGRATIONS_DIR}" 2>/dev/null; then
  echo "::notice::${SERVICE} migrations skipped — ${MIGRATIONS_DIR} is unchanged since ${OLD_SHA}"
  exit 1
fi

run_it "$(git diff --name-only "${OLD_SHA}" -- "${MIGRATIONS_DIR}" | tr '\n' ' ')changed since ${OLD_SHA}"
