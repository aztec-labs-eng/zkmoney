#!/usr/bin/env bash
# Publishes packages/web-wallet/dist to the tier's web-wallet CDN and rolls the /svc proxy
# Lambda's code (Terraform ships the stub zip; this script owns the real code — the same contract
# as the paylink Lambdas). Dispatch via `pnpm deployctl web deploy --target <t>`.
#
# Upload order: hashed assets first (immutable), the unhashed sqlite pair next, the HTML pages last
# and index.html last of all, so a live page never references a missing asset. The
# viewer-request function serves /link and /request from link.html and request.html, so a bundle
# without them is refused. A missing asset must 404, never SPA-fallback: index.html served
# where sqlite3.wasm was expected hangs the PXE boot (iac/docs/web-wallet-hosting.md).
#
# With a preview handle the bundle lands under previews/<handle>/ instead of the bucket root and
# the distribution serves it at https://<handle>.<zone> (viewer-request host routing). Previews
# never roll the shared svc-proxy Lambda and are refused on prod. --prod-backed targets staging's
# prod-preview host (facts web-wallet/prod-preview/*) with a bundle built against prod's backend.
#
# Usage: publish_wallet_bundle.sh <target> [--assets-only | wallet-pr-<n> [--prod-backed]]

set -euo pipefail

DEPLOYCTL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$(cd "${DEPLOYCTL}/../../.." && pwd)"
cd "${REPO_ROOT}"

TARGET="${1:?target required (dev|staging|prod)}"
PREVIEW="${2:-}"
ASSETS_ONLY=false
if [ "${PREVIEW}" = --assets-only ]; then
  PREVIEW=""
  ASSETS_ONLY=true
fi
PROD_BACKED=false
case "${3:-}" in
  "") ;;
  --prod-backed) PROD_BACKED=true ;;
  *) echo "unknown argument '${3}' (only --prod-backed is accepted after the handle)" >&2; exit 1 ;;
esac
DIST="packages/web-wallet/dist"
# index.html's copies with a link card (packages/web-wallet/socialPreview.ts).
ROUTE_PAGES=(link.html request.html pay.html)
LAMBDA_SRC="iac/modules/app-tier/modules/web-wallet/lambda"

if [ -n "${PREVIEW}" ]; then
  [[ "${PREVIEW}" =~ ^wallet-pr-[0-9]+$ ]] || {
    echo "preview handle '${PREVIEW}' must match wallet-pr-<n>" >&2
    exit 1
  }
  [ "${TARGET}" = staging ] || {
    echo "previews are staging-hosted only" >&2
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
for page in "${ROUTE_PAGES[@]}"; do
  [ -f "${DIST}/${page}" ] || {
    echo "no ${DIST}/${page}, which the edge serves at /${page%.html}: a desktop build, or a tree" \
      "without packages/web-wallet/socialPreview.ts (merge next)" >&2
    exit 1
  }
done
[ -f "${DIST}/assets/sqlite3.wasm" ] && [ -f "${DIST}/assets/sqlite3-opfs-async-proxy.js" ] || {
  echo "unhashed sqlite runtime assets missing from ${DIST}/assets — broken build" >&2
  exit 1
}
# Everything in dist is served, and source maps are for Sentry alone.
STRAY_MAP="$(find "${DIST}" -name '*.map' -print -quit)"
[ -z "${STRAY_MAP}" ] || {
  echo "${STRAY_MAP} is a source map and would be published: build with build_wallet_bundle.sh," \
    "which moves the maps out of ${DIST}" >&2
  exit 1
}

# Every preview is a staging-metrics bundle, whichever backend it was built against.
source "${DEPLOYCTL}/bash/lib/target_common.sh"
load_target_env "${TARGET}"
METRICS_SLOT="${TARGET_ENVIRONMENT}"
[ -z "${PREVIEW}" ] || METRICS_SLOT=preview
node packages/metrics-policy/build.mjs "${DIST}/metrics-target.json" "${METRICS_SLOT}"

REGION="$(jq -r .awsRegion "${TARGET_FILE}")"

PROXY_FN=""
if [ "${ASSETS_ONLY}" = true ]; then
  facts="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" web-wallet/bucket web-wallet/distribution-id)"
  { read -r BUCKET; read -r DIST_ID; } <<< "${facts}"
  [ -n "${BUCKET}" ] && [ "${BUCKET}" != NONE ] && [ -n "${DIST_ID}" ] && [ "${DIST_ID}" != NONE ] ||
    { echo "wallet bucket and distribution facts are required" >&2; exit 1; }
elif [ "${PROD_BACKED}" = true ]; then
  read -r BUCKET DIST_ID < <(
    "${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" \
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
    "${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" \
      web-wallet/bucket web-wallet/distribution-id web-wallet/proxy-function | paste -sd' ' -
  )
  for fact in "${BUCKET}" "${DIST_ID}" "${PROXY_FN}"; do
    [ "${fact}" != NONE ] || {
      echo "web-wallet facts are NONE — enable_web_wallet and apply iac/zkmoney-app first" >&2
      exit 1
    }
  done

  if [ -n "${PREVIEW}" ]; then
    DIST_ID="$("${DEPLOYCTL}/bash/shared/read_ssm_facts.sh" "${TARGET}" web-wallet/preview-distribution-id)"
    [ "${DIST_ID}" != NONE ] || {
      echo "web-wallet preview distribution fact is NONE — enable_web_wallet_previews and apply iac/zkmoney-app first" >&2
      exit 1
    }
  fi
fi

# The bucket prefix the viewer-request function maps the preview host to; empty for the tier host.
KEY_PREFIX=""
[ -z "${PREVIEW}" ] || KEY_PREFIX="previews/${PREVIEW}/"
RUNTIME_CACHE_CONTROL="no-cache"
[ -z "${PREVIEW}" ] || RUNTIME_CACHE_CONTROL="no-store,max-age=0"

if [ -z "${PREVIEW}" ] && [ "${ASSETS_ONLY}" = false ]; then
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
  --exclude "*.wasm" --exclude "*.wasm.gz" --exclude "sqlite3-opfs-async-proxy.js"
for wasm in "${DIST}"/assets/*.wasm; do
  base="$(basename "${wasm}")"
  [ "${base}" != "sqlite3.wasm" ] || continue
  aws s3 cp "${wasm}" "s3://${BUCKET}/${KEY_PREFIX}assets/${base}" \
    --content-type application/wasm --cache-control "public,max-age=31536000,immutable"
done
# bb.js's gzipped wasm, which the browser decodes so bb.js need not.
for wasm in "${DIST}"/assets/*.wasm.gz; do
  [ -e "${wasm}" ] || continue
  aws s3 cp "${wasm}" "s3://${BUCKET}/${KEY_PREFIX}assets/$(basename "${wasm}")" \
    --content-type application/wasm --content-encoding gzip \
    --cache-control "public,max-age=31536000,immutable"
done

echo "== unhashed sqlite runtime pair (${RUNTIME_CACHE_CONTROL} — same names every release)"
aws s3 cp "${DIST}/assets/sqlite3.wasm" "s3://${BUCKET}/${KEY_PREFIX}assets/sqlite3.wasm" \
  --content-type application/wasm --cache-control "${RUNTIME_CACHE_CONTROL}"
aws s3 cp "${DIST}/assets/sqlite3-opfs-async-proxy.js" "s3://${BUCKET}/${KEY_PREFIX}assets/sqlite3-opfs-async-proxy.js" \
  --content-type application/javascript --cache-control "${RUNTIME_CACHE_CONTROL}"

echo "== root files, the HTML pages LAST, index.html last of all"
excludes=(--exclude "assets/*" --exclude "index.html")
for page in "${ROUTE_PAGES[@]}"; do excludes+=(--exclude "${page}"); done
aws s3 sync "${DIST}" "s3://${BUCKET}/${KEY_PREFIX%/}" "${excludes[@]}" --cache-control "${RUNTIME_CACHE_CONTROL}"
for page in "${ROUTE_PAGES[@]}" index.html; do
  aws s3 cp "${DIST}/${page}" "s3://${BUCKET}/${KEY_PREFIX}${page}" \
    --content-type "text/html; charset=utf-8" --cache-control "${RUNTIME_CACHE_CONTROL}"
done
# A release ends any notice swap (toggle_maintenance_page.sh); its parked pages are now stale.
if [ -z "${PREVIEW}" ] && [ "${ASSETS_ONLY}" = false ]; then
  for page in "${ROUTE_PAGES[@]}" index.html; do aws s3 rm "s3://${BUCKET}/${page%.html}.live.html" >/dev/null; done
fi

echo "== invalidate"
if [ -n "${PREVIEW}" ]; then
  # Every preview shares this distribution. Entrypoints and unhashed runtime files are no-store;
  # assets are content-hashed, so publishing one PR must not flush every other PR's cache.
  echo "preview publish needs no invalidation"
else
  aws cloudfront create-invalidation --distribution-id "${DIST_ID}" \
    --paths "/" "/index.html" "/link" "/link.html" "/request" "/request.html" "/pay/*" "/pay.html" \
    "/assets/sqlite3.wasm" "/assets/sqlite3-opfs-async-proxy.js" \
    --no-cli-pager >/dev/null
fi

KIND=""
[ "${PROD_BACKED}" != true ] || KIND=" (prod-backed)"
echo "published ${TARGET} web wallet${PREVIEW:+ preview ${PREVIEW}}${KIND} to s3://${BUCKET}/${KEY_PREFIX} (distribution ${DIST_ID})"
