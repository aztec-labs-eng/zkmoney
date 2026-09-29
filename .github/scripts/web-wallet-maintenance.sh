#!/usr/bin/env bash
# Swaps the tier's live HTML pages for the static under-load page, and back. No build: the
# viewer-request function routes every app path to one of these pages, so they flip the whole site.
# "on" parks each live page as <name>.live.html; "off" puts them back. A normal publish deletes the
# parked copies, so "off" never restores pages older than the last release. It is not serialized
# with CI: don't run it while a web-wallet publish is in flight, or the publish can delete a copy
# "on" just parked (S3 versioning still holds it).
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
BUCKET="$(.github/scripts/read-ssm-facts.sh "${TARGET}" web-wallet/bucket)"
DIST_ID="$(.github/scripts/read-ssm-facts.sh "${TARGET}" web-wallet/distribution-id)"
for fact in "${BUCKET}" "${DIST_ID}"; do
  [ -n "${fact}" ] && [ "${fact}" != NONE ] || { echo "web-wallet facts missing for ${TARGET}" >&2; exit 1; }
done

# 0 = present, 1 = confirmed missing; any other error stops the script.
exists() {
  local err
  err="$(aws s3api head-object --region "${REGION}" --bucket "${BUCKET}" --key "$1" 2>&1 >/dev/null)" && return 0
  [[ "${err}" == *"(404)"* ]] && return 1
  echo "${err}" >&2
  exit 1
}

case "${MODE}" in
  on)
    current="$(mktemp)"
    trap 'rm -f "${current}"' EXIT
    swap=()
    for page in "${PAGES[@]}"; do
      # A bundle older than a route page has nothing to swap there.
      exists "${page}" || continue
      aws s3 cp --region "${REGION}" "s3://${BUCKET}/${page}" "${current}" --no-progress >/dev/null
      # Never park the under-load page itself, so a repeated "on" keeps the real page parked.
      cmp -s "${current}" "${PAGE}" ||
        aws s3 cp --region "${REGION}" "s3://${BUCKET}/${page}" "s3://${BUCKET}/${page%.html}.live.html" --no-progress
      swap+=("${page}")
    done
    [ "${#swap[@]}" -gt 0 ] || { echo "no wallet pages in ${BUCKET}" >&2; exit 1; }
    # Swap only once every page is parked, so a failed run leaves the site as it was.
    for page in "${swap[@]}"; do
      aws s3 cp --region "${REGION}" "${PAGE}" "s3://${BUCKET}/${page}" \
        --content-type "text/html; charset=utf-8" --cache-control "no-cache" --no-progress
    done
    ;;
  off)
    restore=()
    for page in "${PAGES[@]}"; do
      if exists "${page%.html}.live.html"; then restore+=("${page}"); fi
    done
    [ "${#restore[@]}" -gt 0 ] || { echo "no parked pages in ${BUCKET} — maintenance is not on" >&2; exit 1; }
    for page in "${restore[@]}"; do
      aws s3 cp --region "${REGION}" "s3://${BUCKET}/${page%.html}.live.html" "s3://${BUCKET}/${page}" \
        --content-type "text/html; charset=utf-8" --cache-control "no-cache" \
        --metadata-directive REPLACE --no-progress
    done
    # Drop the parked copies only once every page is back, so a failed run can be retried.
    for page in "${restore[@]}"; do
      aws s3 rm --region "${REGION}" "s3://${BUCKET}/${page%.html}.live.html"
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
