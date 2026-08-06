#!/usr/bin/env bash
# Upsert the plan comment tf-plan-summary.sh wrote for one Terraform root. The marker
# is what makes it an upsert: a re-plan edits its own comment instead of stacking a
# new one on every push.
#
# Usage: GH_TOKEN=… tf-plan-comment.sh <root> <marker> <pr-number> <owner/repo>

set -euo pipefail

ROOT="${1:?root argument required}"
MARKER="${2:?marker argument required}"
PR_NUMBER="${3:?pr_number argument required}"
REPO="${4:?repo argument required}"

: "${GH_TOKEN:?GH_TOKEN must be set}"

COMMENT_FILE="${ROOT}/plan-comment.md"

if [ -f "${COMMENT_FILE}" ]; then
  BODY="${MARKER}
$(cat "${COMMENT_FILE}")"
else
  BODY="${MARKER}
_No plan output generated for \`${ROOT}\`._"
fi

EXISTING_ID=$(gh api --paginate \
  "repos/${REPO}/issues/${PR_NUMBER}/comments" \
  --jq ".[] | select(.body != null and (.body | startswith(\"${MARKER}\"))) | .id" \
  | head -1)

if [ -n "${EXISTING_ID}" ]; then
  gh api --method PATCH \
    "repos/${REPO}/issues/comments/${EXISTING_ID}" \
    --field body="${BODY}" --silent
  echo "Updated plan comment ${EXISTING_ID} on PR #${PR_NUMBER}"
else
  gh api --method POST \
    "repos/${REPO}/issues/${PR_NUMBER}/comments" \
    --field body="${BODY}" --silent
  echo "Posted plan comment on PR #${PR_NUMBER}"
fi
