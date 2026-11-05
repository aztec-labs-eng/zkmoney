#!/usr/bin/env bash
# Publishes packages/marketing-web/dist to the tier's apex bucket (iac/apex). Hashed assets go
# first and index.html last, so a live page never references a missing file. Old assets are kept
# for pages still open.
#
# Usage: marketing-web-publish.sh <staging|prod>   (after pnpm --filter @obsidion/marketing-web build)
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${REPO_ROOT}"
TARGET="${1:?target required (staging|prod)}"
DIST="packages/marketing-web/dist"

[ -f "${DIST}/index.html" ] || {
  echo "no ${DIST}/index.html — build first (pnpm --filter @obsidion/marketing-web build)" >&2
  exit 1
}

read -r BUCKET DIST_ID < <(
  .github/scripts/read-ssm-facts.sh -o "${TARGET}" apex/bucket apex/distribution-id | paste -sd' ' -
)
[ "${BUCKET}" != NONE ] && [ "${DIST_ID}" != NONE ] || {
  echo "${TARGET} has no apex site facts — it does not serve the site (serve_site in iac/apex)" >&2
  exit 1
}

echo "== hashed assets (immutable)"
aws s3 sync --only-show-errors "${DIST}/assets" "s3://${BUCKET}/assets" --cache-control "public,max-age=31536000,immutable"

echo "== unhashed files"
aws s3 sync --only-show-errors "${DIST}" "s3://${BUCKET}" --exclude "assets/*" --exclude "index.html" --cache-control "no-cache"

echo "== index.html"
aws s3 cp --only-show-errors "${DIST}/index.html" "s3://${BUCKET}/index.html" \
  --content-type "text/html; charset=utf-8" --cache-control "no-cache"

echo "== invalidate"
aws cloudfront create-invalidation --distribution-id "${DIST_ID}" --paths "/*" --no-cli-pager >/dev/null

echo "published ${TARGET} marketing site to s3://${BUCKET} (distribution ${DIST_ID})"
