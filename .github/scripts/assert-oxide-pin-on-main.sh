#!/usr/bin/env bash
# Fail when the committed `vendor/oxide` pin is not an ancestor of oxide's `main`,
# or of `OXIDE_BRANCH` when set.
#
# A pin reachable only from an unmerged oxide branch builds fine and passes every
# other gate, so it goes unnoticed until a downstream branch pins something else
# and the two gitlinks diverge — a submodule holds one value, so that conflict
# cannot be resolved from either side. Pinning ahead of merge is legitimate while
# a feature is in flight; carrying it INTO next/main is what this rejects.
#
# Asks the API rather than cloning: the pin is a gitlink in this repo's own tree,
# and `compare/main...<pin>` answers ancestry without fetching oxide at all.
set -euo pipefail

OXIDE_REPO="${OXIDE_REPO:-aztec-labs-eng/oxide}"
OXIDE_BRANCH="${OXIDE_BRANCH:-main}"

pin=$(git ls-tree HEAD vendor/oxide | awk '{print $3}')
if [ -z "$pin" ]; then
  echo "::error::no vendor/oxide gitlink in HEAD — has the submodule been removed?"
  exit 1
fi
echo "vendor/oxide pin: $pin"

# behind    → pin is a strict ancestor of main
# identical → pin IS main's tip
# ahead / diverged → not on main
# `gh api` writes the error body to STDOUT on a failed call, so a `|| echo unreachable`
# fallback would capture the body concatenated with the sentinel and fall through to the
# "not on main" arm — reporting a bad pin when the real fault is a token that cannot read
# oxide. Overwrite on non-zero exit instead, so the sentinel is the only value that survives.
if ! status=$(gh api "repos/${OXIDE_REPO}/compare/${OXIDE_BRANCH}...${pin}" --jq '.status' 2>/dev/null); then
  status="unreachable"
fi

case "$status" in
  behind|identical)
    echo "OK — pin is on ${OXIDE_BRANCH} (compare status: ${status})"
    ;;
  unreachable)
    echo "::error::could not read ${OXIDE_REPO} — the token needs read access to it."
    echo "The default GITHUB_TOKEN is scoped to this repository only; set OXIDE_READ_TOKEN"
    echo "(or OXIDE_SUBMODULE_PAT, which already has oxide read access)."
    exit 1
    ;;
  *)
    echo "::error::vendor/oxide pin ${pin} is not on ${OXIDE_REPO}@${OXIDE_BRANCH} (status: ${status})."
    cat <<MSG
Remedy — one of:
  * Land the oxide work on ${OXIDE_BRANCH} and re-pin to the merged SHA.
  * If the pin is deliberately ahead of merge, this PR is not ready to
    merge. Add the 'pin-pre-merge' label to record that and unblock,
    then drop the label once oxide has merged.
Ancestry: https://github.com/${OXIDE_REPO}/compare/${OXIDE_BRANCH}...${pin}
MSG
    exit 1
    ;;
esac
