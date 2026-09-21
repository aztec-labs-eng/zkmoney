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
# never roll the shared svc-proxy Lambda and are refused on prod. --prod-backed targets staging's
# prod-preview host (facts web-wallet/prod-preview/*) with a bundle built against prod's backend.
#
# Usage: web-wallet-publish.sh <target> [wallet-pr-<n> [--prod-backed]]

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${REPO_ROOT}"

TARGET="${1:?target required (staging|prod)}"
PREVIEW="${2:-}"
GENERATION=false
[[ "${PREVIEW}" =~ ^wallet-gen-[a-z0-9][a-z0-9-]{0,23}$ ]] && GENERATION=true
PROD_BACKED=false
case "${3:-}" in
  "") ;;
  --prod-backed) PROD_BACKED=true ;;
  *) echo "unknown argument '${3}' (only --prod-backed is accepted after the handle)" >&2; exit 1 ;;
esac
if [ "${GENERATION}" = true ] && { [ "${TARGET}" != staging ] || [ "${PROD_BACKED}" = true ]; }; then
  echo "generation hosts require staging and cannot use the prod-backed host" >&2
  exit 1
fi
DIST="packages/web-wallet/dist"
LAMBDA_SRC="iac/modules/app-tier/modules/web-wallet/lambda"

if [ -n "${PREVIEW}" ]; then
  [[ "${PREVIEW}" =~ ^wallet-pr-[0-9]+$ ]] || [ "${GENERATION}" = true ] || {
    echo "preview handle '${PREVIEW}' must match wallet-pr-<n> or wallet-gen-<generation>" >&2
    exit 1
  }
  [ "${TARGET}" != prod ] || {
    echo "previews are staging-hosted only — refusing a prod preview publish" >&2
    exit 1
  }
elif [ "${PROD_BACKED}" = true ]; then
  echo "--prod-backed needs a preview handle" >&2
  exit 1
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

# Every preview is a staging-metrics bundle, whichever backend it was built against.
METRICS_SLOT="${TARGET}"
[ -z "${PREVIEW}" ] || METRICS_SLOT=preview
node packages/metrics-policy/build.mjs "${DIST}/metrics-target.json" "${METRICS_SLOT}"

REGION="$(jq -r .awsRegion "targets/${TARGET}.json")"
if [ "${GENERATION}" = true ]; then
  [ -f "${DIST}/build-target.json" ] || { echo "generation build stamp missing" >&2; exit 1; }
  ACCOUNT="$(jq -r .awsAccountId "targets/${TARGET}.json")"
  [ "$(aws sts get-caller-identity --query Account --output text)" = "${ACCOUNT}" ] || {
    echo "AWS account differs from the staging target" >&2; exit 1
  }
fi

PROXY_FN=""
if [ "${PROD_BACKED}" = true ]; then
  read -r BUCKET DIST_ID < <(
    .github/scripts/read-ssm-facts.sh "${TARGET}" \
      web-wallet/prod-preview/bucket web-wallet/prod-preview/distribution-id | paste -sd' ' -
  )
  for fact in "${BUCKET}" "${DIST_ID}"; do
    [ "${fact}" != NONE ] || {
      echo "web-wallet/prod-preview facts are NONE — set web_wallet_prod_preview_zone and apply iac/zkmoney-app first" >&2
      exit 1
    }
  done
else
  read -r BUCKET DIST_ID PROXY_FN < <(
    .github/scripts/read-ssm-facts.sh "${TARGET}" \
      web-wallet/bucket web-wallet/distribution-id web-wallet/proxy-function | paste -sd' ' -
  )
  for fact in "${BUCKET}" "${DIST_ID}" "${PROXY_FN}"; do
    [ "${fact}" != NONE ] || {
      echo "web-wallet facts are NONE — enable_web_wallet and apply iac/zkmoney-app first" >&2
      exit 1
    }
  done

  if [ -n "${PREVIEW}" ]; then
    DIST_ID="$(.github/scripts/read-ssm-facts.sh "${TARGET}" web-wallet/preview-distribution-id)"
    [ "${DIST_ID}" != NONE ] || {
      echo "web-wallet preview distribution fact is NONE — enable_web_wallet_previews and apply iac/zkmoney-app first" >&2
      exit 1
    }
  fi
fi

if [ "${GENERATION}" = true ]; then
  aws s3api head-bucket --bucket "${BUCKET}" --expected-bucket-owner "${ACCOUNT}"
  aws cloudfront get-distribution --id "${DIST_ID}" --output json | jq -e --arg bucket "${BUCKET}" --arg region "${REGION}" '
    .Distribution.DistributionConfig as $c |
    $c.Enabled == true and
    ($c.Aliases.Items | index("*.staging.zk.money") != null) and
    ($c.DefaultCacheBehavior.TargetOriginId as $id |
      any($c.Origins.Items[]; .Id == $id and
        .DomainName == ($bucket + ".s3." + $region + ".amazonaws.com") and
        (.OriginPath // "") == ""))
  ' >/dev/null || { echo "generation distribution does not serve the checked staging bucket and host" >&2; exit 1; }
fi

# The bucket prefix the viewer-request function maps the preview host to; empty for the tier host.
KEY_PREFIX=""
[ -z "${PREVIEW}" ] || KEY_PREFIX="previews/${PREVIEW}/"
[ "${GENERATION}" != true ] || KEY_PREFIX="generations/${PREVIEW}/"
RUNTIME_CACHE_CONTROL="no-cache"
[ -z "${PREVIEW}" ] || RUNTIME_CACHE_CONTROL="no-store,max-age=0"

if [ -z "${PREVIEW}" ] && [ "${TARGET}" = staging ]; then
  .github/scripts/assert-canonical-unmanaged.sh "$BUCKET" "$REGION"
fi

if [ -z "${PREVIEW}" ]; then
  echo "== roll svc-proxy code (${PROXY_FN})"
  ZIP="$(mktemp -t svc-proxy-XXXXXX).zip"
  trap 'rm -f "${ZIP}"' EXIT
  (cd "${LAMBDA_SRC}" && zip -q -j "${ZIP}" index.mjs)
  aws lambda update-function-code --region "${REGION}" \
    --function-name "${PROXY_FN}" --zip-file "fileb://${ZIP}" --no-cli-pager >/dev/null
fi

echo "== hashed assets (immutable)"
aws s3 sync "${DIST}/assets" "s3://${BUCKET}/${KEY_PREFIX}assets" \
  --cache-control "public,max-age=31536000,immutable" \
  --exclude "*.wasm" --exclude "sqlite3-opfs-async-proxy.js"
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

echo "== root files, then index.html"
STAMP_EXCLUDES=()
if [ "${GENERATION}" = true ]; then
  # The stamp marks a complete generation. Remove it before the first root write, so a retry
  # over a completed prefix never shows the old stamp beside files that are still changing.
  STAMP_EXCLUDES=(--exclude "build-target.json")
  aws s3 rm "s3://${BUCKET}/${KEY_PREFIX}build-target.json"
fi
aws s3 sync "${DIST}" "s3://${BUCKET}/${KEY_PREFIX%/}" \
  --exclude "assets/*" --exclude "index.html" "${STAMP_EXCLUDES[@]}" --cache-control "${RUNTIME_CACHE_CONTROL}"
aws s3 cp "${DIST}/index.html" "s3://${BUCKET}/${KEY_PREFIX}index.html" \
  --content-type "text/html; charset=utf-8" --cache-control "${RUNTIME_CACHE_CONTROL}"

if [ "${GENERATION}" = true ]; then
  VERIFY_DIR="$(mktemp -d)"
  trap 'rm -rf "${VERIFY_DIR}"' EXIT
  # One transfer for the whole prefix. `aws s3 sync` takes no --expected-bucket-owner, so the owner
  # check above observes the bucket but does not pin it for these reads. The uploads it verifies
  # carry no pin either, so the accepted window is the same one the uploads already accept.
  aws s3 sync "s3://${BUCKET}/${KEY_PREFIX%/}" "${VERIFY_DIR}" --only-show-errors
  while IFS= read -r -d '' file; do
    key="${file#${DIST}/}"
    [ "${key}" != build-target.json ] || continue
    cmp -s "${file}" "${VERIFY_DIR}/${key}" || { echo "published object differs: ${key}" >&2; exit 1; }
  done < <(find "${DIST}" -type f -print0)
  aws s3 cp "${DIST}/build-target.json" "s3://${BUCKET}/${KEY_PREFIX}build-target.json" \
    --content-type application/json --cache-control "${RUNTIME_CACHE_CONTROL}"
fi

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

KIND=""
[ "${PROD_BACKED}" != true ] || KIND=" (prod-backed)"
echo "published ${TARGET} web wallet${PREVIEW:+ preview ${PREVIEW}}${KIND} to s3://${BUCKET}/${KEY_PREFIX} (distribution ${DIST_ID})"
