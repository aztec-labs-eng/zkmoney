#!/usr/bin/env bash
# tf-plan-comment.sh — Upsert a Terraform plan comment on a PR.
#
# Replaces the actions/github-script block that was copy-pasted verbatim into
# upgrade-staging-core-infra.yml, upgrade-staging-app-infra.yml and
# upgrade-prod-core-infra.yml.
#
# Reads the markdown the preceding "Build plan summary" step wrote to
# <root>/plan-comment.md. The marker is what makes this an upsert: a re-plan
# on the same PR edits the existing comment instead of stacking a new one.
#
# Usage:
#   tf-plan-comment.sh <root> <marker> <pr_number> <repo>
#
# Arguments:
#   root       — Terraform root directory (e.g. iac/envs/staging/app)
#   marker     — HTML comment marker identifying this root's comment
#                (e.g. <!-- iac-staging-app-plan -->)
#   pr_number  — GitHub PR number (from github.event.pull_request.number)
#   repo       — owner/repo slug (from github.repository)
#
# Environment:
#   GH_TOKEN — token with pull-requests:write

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
