#!/usr/bin/env bash
# Swaps the tier's live HTML pages for a static notice page (under-load or maintenance), and back. No build: the
# viewer-request function routes every app path to one of these pages, so they flip the whole site.
# "on" parks each live page as <name>.live.html; "off" puts them back. A normal publish deletes the
# parked copies, so "off" never restores pages older than the last release. It is not serialized
# with CI: don't run it while a web-wallet publish is in flight, or the publish can delete a copy
# "on" just parked (S3 versioning still holds it).
#
# Usage: toggle_maintenance_page.sh <target> on|off [under-load|maintenance] ["YYYY-MM-DD HH:MM" UTC end]

set -euo pipefail

DEPLOYCTL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$(cd "${DEPLOYCTL}/../../.." && pwd)"
cd "${REPO_ROOT}"

TARGET="${1:?target required (staging|prod)}"
MODE="${2:?mode required (on|off)}"
PAGE="packages/web-wallet/maintenance/${3:-under-load}.html"
[ -f "${PAGE}" ] || { echo "no notice page ${PAGE}" >&2; exit 1; }

current="$(mktemp)"
rendered="$(mktemp)"
trap 'rm -f "${current}" "${rendered}"' EXIT
# The maintenance page says when it ends, if given. Strict format: it lands in HTML.
UNTIL="${4:-}"
if [ "${MODE}" = on ] && [ -n "${UNTIL}" ]; then
  [[ "${UNTIL}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}$ ]] ||
    { echo "end time must be YYYY-MM-DD HH:MM (UTC), got '${UNTIL}'" >&2; exit 1; }
  UNTIL_ISO="${UNTIL/ /T}:00Z"
  sed "s/data-until=\"\"/data-until=\"${UNTIL_ISO}\"/" "${PAGE}" >"${rendered}"
  grep -q "data-until=\"${UNTIL_ISO}\"" "${rendered}" || { echo "${PAGE} shows no end time" >&2; exit 1; }
  PAGE="${rendered}"
fi

# Keep in step with ROUTE_PAGES in publish_wallet_bundle.sh.
PAGES=(index.html link.html request.html split.html pay.html)

REGION="$(jq -r .awsRegion "targets/${TARGET}.json")"
BUCKET="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" web-wallet/bucket)"
DIST_ID="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" web-wallet/distribution-id)"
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

# Whether an existing page is a notice page, from any revision: they all carry this tag.
shows_notice() {
  aws s3 cp --region "${REGION}" "s3://${BUCKET}/$1" "${current}" --no-progress >/dev/null
  grep -q '<meta name="zk-money-under-load"' "${current}"
}

case "${MODE}" in
  on)
    swap=()
    for page in "${PAGES[@]}"; do
      # A bundle older than a route page has nothing to swap there.
      exists "${page}" || continue
      # Never park a notice page itself, so a repeated "on" keeps the real page parked.
      shows_notice "${page}" ||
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
  --paths "/" "/index.html" "/link" "/link.html" "/request" "/request.html" "/split" "/split.html" "/pay/*" "/pay.html" \
  --no-cli-pager >/dev/null

if [ "${MODE}" = off ]; then
  # A publish racing "on" can delete a parked copy, leaving its page on the notice.
  stuck=()
  for page in "${PAGES[@]}"; do
    if exists "${page}" && shows_notice "${page}"; then stuck+=("${page}"); fi
  done
  if [ "${#stuck[@]}" -gt 0 ]; then
    echo "still on a notice page with no parked copy: ${stuck[*]}. Fix: publish the wallet or restore from S3 versioning" >&2
    exit 1
  fi
  [ "${#restore[@]}" -gt 0 ] || { echo "no parked pages in ${BUCKET} — maintenance is not on" >&2; exit 1; }
fi
echo "${TARGET} web wallet maintenance ${MODE} (s3://${BUCKET}, distribution ${DIST_ID})"
