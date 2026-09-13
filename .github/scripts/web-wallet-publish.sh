#!/usr/bin/env bash
# Publishes packages/web-wallet/dist to the tier's web-wallet CDN and rolls the /svc proxy
# Lambda's code (Terraform ships the stub zip; this script owns the real code — the same contract
# as the paylink Lambdas). Dispatch via `scripts/deployctl web deploy --target <t>`.
#
# Upload order is load-bearing: hashed assets first (immutable), the unhashed sqlite pair next,
# index.html last, so a live index never
# references a missing asset. A missing asset must 404, never SPA-fallback: index.html served
# where sqlite3.wasm was expected hangs the PXE boot (docs/deploy-runbook.md Part 3).
#
# With a preview handle the bundle lands under previews/<handle>/ instead of the bucket root and
# the distribution serves it at https://<handle>.<zone> (viewer-request host routing). Previews
# never roll the shared svc-proxy Lambda and are refused on prod.
#
# Usage: web-wallet-publish.sh <target> [wallet-pr-<n>]

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${REPO_ROOT}"

TARGET="${1:?target required (staging|prod)}"
PREVIEW="${2:-}"
DIST="packages/web-wallet/dist"
LAMBDA_SRC="iac/modules/backend-tier/modules/web-wallet/lambda"

if [ -n "${PREVIEW}" ]; then
  [[ "${PREVIEW}" =~ ^wallet-pr-[0-9]+$ ]] || {
    echo "preview handle '${PREVIEW}' must match wallet-pr-<n>" >&2
    exit 1
  }
  [ "${TARGET}" != prod ] || {
    echo "previews are staging-only — refusing a prod preview publish" >&2
    exit 1
  }
fi

[ -f "${DIST}/index.html" ] || {
  echo "no ${DIST}/index.html — build the web wallet first (pnpm --filter web-wallet build)" >&2
  exit 1
}
[ -f "${DIST}/assets/sqlite3.wasm" ] && [ -f "${DIST}/assets/sqlite3-opfs-async-proxy.js" ] || {
  echo "unhashed sqlite runtime assets missing from ${DIST}/assets — broken build" >&2
  exit 1
}
# The campaign's frame loads this path on the canonical host; a stale dist without it would
# publish a 404 the CDN then caches.
[ -f "${DIST}/bridge.html" ] || {
  echo "no ${DIST}/bridge.html — the build did not emit the hand-off bridge page" >&2
  exit 1
}
node packages/web-wallet/scripts/assert-bridge-standalone.mjs standalone

node scripts/metrics/build.mjs "${DIST}/metrics-target.json" "${TARGET}"

REGION="$(jq -r .awsRegion "targets/${TARGET}.json")"

read -r BUCKET DIST_ID PROXY_FN < <(
  .github/scripts/read-ssm-facts.sh "${TARGET}" \
    web-wallet/bucket web-wallet/distribution-id web-wallet/proxy-function | paste -sd' ' -
)
read -r RUM_MONITOR_ID RUM_IDENTITY_POOL RUM_REGION RUM_SAMPLE_RATE RUM_SOURCE_MAP_BUCKET < <(
  .github/scripts/read-ssm-facts.sh -o "${TARGET}" \
    web-wallet/rum-app-monitor-id web-wallet/rum-identity-pool-id web-wallet/rum-region \
    web-wallet/rum-session-sample-rate web-wallet/rum-source-map-bucket | paste -sd' ' -
)
for fact in "${BUCKET}" "${DIST_ID}" "${PROXY_FN}"; do
  [ "${fact}" != NONE ] || {
    echo "web-wallet facts are NONE — enable_web_wallet and apply iac/deployment first" >&2
    exit 1
  }
done

RELEASE_ID="${GITHUB_SHA:-$(git rev-parse HEAD)}"
[[ "${RELEASE_ID}" =~ ^[a-f0-9]{40,64}$ ]] || {
  echo "release id must be a full Git commit SHA" >&2
  exit 1
}

# RUM facts are deliberately optional during the infrastructure rollout. A missing or malformed
# set emits a disabled runtime config; source maps still stay out of the public application bucket.
RUM_ENABLED=false
RUM_CONFIG_RATE=0
if [ -z "${PREVIEW}" ] &&
  [ -n "${RUM_MONITOR_ID}" ] && [ "${RUM_MONITOR_ID}" != NONE ] &&
  [ -n "${RUM_IDENTITY_POOL}" ] && [ "${RUM_IDENTITY_POOL}" != NONE ] &&
  [ -n "${RUM_REGION}" ] && [ "${RUM_REGION}" != NONE ] &&
  [ -n "${RUM_SOURCE_MAP_BUCKET}" ] && [ "${RUM_SOURCE_MAP_BUCKET}" != NONE ] &&
  jq -en --arg rate "${RUM_SAMPLE_RATE}" \
    '$rate | try tonumber catch -1 | . >= 0 and . <= 1' >/dev/null; then
  RUM_ENABLED=true
  RUM_CONFIG_RATE="${RUM_SAMPLE_RATE}"
fi

jq -n \
  --argjson enabled "${RUM_ENABLED}" \
  --arg appMonitorId "${RUM_MONITOR_ID}" \
  --arg identityPoolId "${RUM_IDENTITY_POOL}" \
  --arg region "${RUM_REGION}" \
  --arg releaseId "${RELEASE_ID}" \
  --argjson sessionSampleRate "${RUM_CONFIG_RATE}" \
  '{enabled:$enabled,appMonitorId:$appMonitorId,identityPoolId:$identityPoolId,region:$region,releaseId:$releaseId,sessionSampleRate:$sessionSampleRate}' \
  > "${DIST}/rum-config.json"

if [ -n "${PREVIEW}" ]; then
  DIST_ID="$(.github/scripts/read-ssm-facts.sh "${TARGET}" web-wallet/preview-distribution-id)"
  [ "${DIST_ID}" != NONE ] || {
    echo "web-wallet preview distribution fact is NONE — enable_web_wallet_previews and apply iac/deployment first" >&2
    exit 1
  }
fi

# The bucket prefix the viewer-request function maps the preview host to; empty for the tier host.
KEY_PREFIX=""
[ -z "${PREVIEW}" ] || KEY_PREFIX="previews/${PREVIEW}/"
RUNTIME_CACHE_CONTROL="no-cache"
[ -z "${PREVIEW}" ] || RUNTIME_CACHE_CONTROL="no-store,max-age=0"

if [ -z "${PREVIEW}" ]; then
  echo "== roll svc-proxy code (${PROXY_FN})"
  ZIP="$(mktemp -t svc-proxy-XXXXXX).zip"
  trap 'rm -f "${ZIP}"' EXIT
  (cd "${LAMBDA_SRC}" && zip -q -j "${ZIP}" index.mjs)
  aws lambda update-function-code --region "${REGION}" \
    --function-name "${PROXY_FN}" --zip-file "fileb://${ZIP}" --no-cli-pager >/dev/null
fi

if [ "${RUM_ENABLED}" = true ]; then
  shopt -s nullglob
  SOURCE_MAPS=("${DIST}"/assets/*.map)
  [ "${#SOURCE_MAPS[@]}" -gt 0 ] || {
    echo "no browser source maps found for release ${RELEASE_ID}" >&2
    exit 1
  }
  echo "== private RUM source maps (${RELEASE_ID})"
  aws s3 cp "${DIST}/assets" "s3://${RUM_SOURCE_MAP_BUCKET}/${RELEASE_ID}/" --recursive \
    --exclude "*" --include "*.map" --content-type application/json --cache-control "private,no-store"
else
  echo "== RUM disabled (preview or monitor facts unavailable)"
fi

echo "== hashed assets (immutable)"
aws s3 sync "${DIST}/assets" "s3://${BUCKET}/${KEY_PREFIX}assets" \
  --cache-control "public,max-age=31536000,immutable" \
  --exclude "*.wasm" --exclude "*.map" --exclude "sqlite3-opfs-async-proxy.js"
for wasm in "${DIST}"/assets/*.wasm; do
  base="$(basename "${wasm}")"
  [ "${base}" != "sqlite3.wasm" ] || continue
  aws s3 cp "${wasm}" "s3://${BUCKET}/${KEY_PREFIX}assets/${base}" \
    --content-type application/wasm --cache-control "public,max-age=31536000,immutable"
done

echo "== unhashed sqlite runtime pair (${RUNTIME_CACHE_CONTROL} — same names every release)"
aws s3 cp "${DIST}/assets/sqlite3.wasm" "s3://${BUCKET}/${KEY_PREFIX}assets/sqlite3.wasm" \
  --content-type application/wasm --cache-control "${RUNTIME_CACHE_CONTROL}"
aws s3 cp "${DIST}/assets/sqlite3-opfs-async-proxy.js" "s3://${BUCKET}/${KEY_PREFIX}assets/sqlite3-opfs-async-proxy.js" \
  --content-type application/javascript --cache-control "${RUNTIME_CACHE_CONTROL}"

echo "== root files, index.html LAST"
aws s3 sync "${DIST}" "s3://${BUCKET}/${KEY_PREFIX%/}" \
  --exclude "assets/*" --exclude "*.map" --exclude "index.html" --cache-control "${RUNTIME_CACHE_CONTROL}"
aws s3 cp "${DIST}/index.html" "s3://${BUCKET}/${KEY_PREFIX}index.html" \
  --content-type "text/html; charset=utf-8" --cache-control "${RUNTIME_CACHE_CONTROL}"

echo "== invalidate"
if [ -n "${PREVIEW}" ]; then
  # Every preview shares this distribution. Entrypoints and unhashed runtime files are no-store;
  # assets are content-hashed, so publishing one PR must not flush every other PR's cache.
  echo "preview publish needs no invalidation"
else
  aws cloudfront create-invalidation --distribution-id "${DIST_ID}" \
    --paths "/" "/index.html" "/bridge.html" "/assets/sqlite3.wasm" "/assets/sqlite3-opfs-async-proxy.js" \
    --no-cli-pager >/dev/null
fi

echo "published ${TARGET} web wallet${PREVIEW:+ preview ${PREVIEW}} to s3://${BUCKET}/${KEY_PREFIX} (distribution ${DIST_ID})"
