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
# With `PIN_BASE` set to the commit a pull request merges into, it also fails
# when the pin leaves out commits that commit's pin has. An older pin is on main
# too, so the assertion above passes it, and the merge takes the wallet back to
# an older oxide.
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

# A push has no base to compare with: the workflow sets PIN_BASE on a pull request only.
[ -n "${PIN_BASE:-}" ] || exit 0

# There HEAD is GitHub's merge of the head into the base and PIN_BASE its first parent, the
# base's tip. A branch that never moved the gitlink takes the base's pin in that merge, so a
# branch that is only stale has the base's pin here.
if ! git rev-parse --verify --quiet "${PIN_BASE}^{commit}" >/dev/null; then
  echo "::error::base commit ${PIN_BASE} is not in this clone — the checkout needs fetch-depth: 2 to bring the merge's parents."
  exit 1
fi
base_pin=$(git ls-tree "$PIN_BASE" vendor/oxide | awk '{print $3}')
echo "base's vendor/oxide pin: $base_pin"
if [ "$base_pin" = "$pin" ]; then
  echo "OK — pin is the base's pin"
  exit 0
fi

# ahead    → the base's pin is a strict ancestor of the pin
# behind   → the pin is a strict ancestor of the base's: a backward move
# diverged → neither holds the other, so the pin still leaves out commits the base's has
if ! compared=$(gh api "repos/${OXIDE_REPO}/compare/${base_pin}...${pin}" --jq '"\(.status) \(.ahead_by) \(.behind_by)"' 2>/dev/null); then
  compared="unreachable"
fi
read -r status ahead behind <<<"$compared"

case "$status" in
  ahead)
    echo "OK — pin is ${ahead} commit(s) ahead of the base's pin"
    ;;
  behind|diverged)
    echo "::error::vendor/oxide pin ${pin} leaves out ${behind} commit(s) that the base's pin ${base_pin} has (status: ${status})."
    cat <<MSG
Merging this pull request would take the wallet back to an oxide without them.
Remedy — one of:
  * If the move is not intended, bring the branch up to the base's pin, or to
    a commit on ${OXIDE_BRANCH} that holds it:
      git -C vendor/oxide fetch origin
      git -C vendor/oxide checkout ${base_pin}
      git add vendor/oxide
  * If the pin must go back, say why in the pull request description. This
    check stays red, so the reviewer sees the move and decides on it.
Ancestry: https://github.com/${OXIDE_REPO}/compare/${base_pin}...${pin}
MSG
    exit 1
    ;;
  *)
    echo "::error::could not compare ${base_pin}...${pin} on ${OXIDE_REPO} (status: ${status})."
    echo "The read that placed the pin on ${OXIDE_BRANCH} succeeded, so the token reads ${OXIDE_REPO}:"
    echo "either the base's pin is not a commit there, or the call failed and a re-run clears it."
    exit 1
    ;;
esac
