#!/usr/bin/env bash
# Upserts a plan comment on a pull request. The marker makes it an upsert: a re-plan edits its own
# comment instead of stacking a new one on every push.
#
# Usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/repo post_plan_comment.sh <pr-number> <marker> <body-file>

set -euo pipefail

pr="${1:?pr number required}"
marker="${2:?marker required}"
body="${marker}
$(cat "${3:?body file required}")"
: "${GH_TOKEN:?GH_TOKEN must be set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must be set}"

existing_id=$(gh api --paginate \
  "repos/${GITHUB_REPOSITORY}/issues/${pr}/comments" \
  --jq ".[] | select(.body != null and (.body | startswith(\"${marker}\"))) | .id" | head -1)
if [ -n "${existing_id}" ]; then
  gh api --method PATCH "repos/${GITHUB_REPOSITORY}/issues/comments/${existing_id}" \
    --field body="${body}" --silent
  echo "Updated plan comment ${existing_id} on PR #${pr}"
else
  gh api --method POST "repos/${GITHUB_REPOSITORY}/issues/${pr}/comments" \
    --field body="${body}" --silent
  echo "Posted plan comment on PR #${pr}"
fi
