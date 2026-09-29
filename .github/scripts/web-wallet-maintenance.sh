#!/usr/bin/env bash
# Swaps the tier's live HTML pages for the static under-load page, and back. No build: the
# viewer-request function routes every app path to one of these pages, so they flip the whole site.
# "on" parks each live page as <name>.live.html; "off" puts them back. A normal publish deletes the
# parked copies, so "off" never restores pages older than the last release.
#
# Usage: web-wallet-maintenance.sh <target> on|off

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${REPO_ROOT}"

TARGET="${1:?target required (staging|prod)}"
MODE="${2:?mode required (on|off)}"
PAGE="packages/web-wallet/maintenance/under-load.html"
# Keep in step with ROUTE_PAGES in web-wallet-publish.sh.
PAGES=(index.html link.html request.html)

REGION="$(jq -r .awsRegion "targets/${TARGET}.json")"
read -r BUCKET DIST_ID < <(
  .github/scripts/read-ssm-facts.sh "${TARGET}" web-wallet/bucket web-wallet/distribution-id | paste -sd' ' -
)

parked() { aws s3api head-object --region "${REGION}" --bucket "${BUCKET}" --key "$1" >/dev/null 2>&1; }

case "${MODE}" in
  on)
    for page in "${PAGES[@]}"; do
      live="${page%.html}.live.html"
      # Park only once: a second "on" must not park the under-load page over the real one.
      parked "${live}" || aws s3 cp --region "${REGION}" "s3://${BUCKET}/${page}" "s3://${BUCKET}/${live}" --no-progress
      aws s3 cp --region "${REGION}" "${PAGE}" "s3://${BUCKET}/${page}" \
        --content-type "text/html; charset=utf-8" --cache-control "no-cache" --no-progress
    done
    ;;
  off)
    for page in "${PAGES[@]}"; do
      parked "${page%.html}.live.html" || { echo "no parked ${page%.html}.live.html in ${BUCKET} — maintenance is not on" >&2; exit 1; }
    done
    for page in "${PAGES[@]}"; do
      live="${page%.html}.live.html"
      aws s3 cp --region "${REGION}" "s3://${BUCKET}/${live}" "s3://${BUCKET}/${page}" \
        --content-type "text/html; charset=utf-8" --cache-control "no-cache" \
        --metadata-directive REPLACE --no-progress
      aws s3 rm --region "${REGION}" "s3://${BUCKET}/${live}"
    done
    ;;
  *)
    echo "mode must be on or off, got '${MODE}'" >&2
    exit 1
    ;;
esac

aws cloudfront create-invalidation --distribution-id "${DIST_ID}" \
  --paths "/" "/index.html" "/link" "/link.html" "/request" "/request.html" --no-cli-pager >/dev/null
echo "${TARGET} web wallet maintenance ${MODE} (s3://${BUCKET}, distribution ${DIST_ID})"
