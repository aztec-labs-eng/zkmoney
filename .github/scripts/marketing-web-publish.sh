#!/usr/bin/env bash
# Publishes packages/marketing-web/dist to the tier's apex bucket (iac/websites). Hashed assets go
# first and index.html last, so a live page never references a missing file. Old assets are kept
# for pages still open. With a handle, publishes a PR preview to previews/<handle>/ on staging,
# built with --base=/previews/<handle>/.
#
# Usage: marketing-web-publish.sh <staging|prod> [marketing-pr-<n>]
#   (after pnpm --filter @obsidion/marketing-web build)
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${REPO_ROOT}"
TARGET="${1:?target required (staging|prod)}"
HANDLE="${2:-}"
DIST="packages/marketing-web/dist"
PREFIX=""
if [ -n "${HANDLE}" ]; then
  [[ "${HANDLE}" =~ ^marketing-pr-[0-9]+$ ]] || { echo "invalid preview handle: ${HANDLE}" >&2; exit 1; }
  [ "${TARGET}" = staging ] || { echo "previews publish to staging only" >&2; exit 1; }
  PREFIX="previews/${HANDLE}/"
fi

[ -f "${DIST}/index.html" ] || {
  echo "no ${DIST}/index.html — build first (pnpm --filter @obsidion/marketing-web build)" >&2
  exit 1
}

# Staging stays out of search: a disallow-all robots.txt and a noindex meta on a copy of the build.
# X's crawler alone may read a donation link's share page and card, so a staging link can be
# tested on X.
if [ "${TARGET}" = staging ]; then
  STAGED="$(mktemp -d)"
  trap 'rm -rf "${STAGED}"' EXIT
  cp -R "${DIST}/." "${STAGED}/"
  printf 'User-agent: Twitterbot\nAllow: /d?\nAllow: /xcard/\nDisallow: /\n\nUser-agent: *\nDisallow: /\n' >"${STAGED}/robots.txt"
  rm -f "${STAGED}/sitemap.xml"
  sed -i.bak 's|</head>|<meta name="robots" content="noindex, nofollow" /></head>|' "${STAGED}/index.html"
  rm -f "${STAGED}/index.html.bak"
  grep -q 'name="robots" content="noindex, nofollow"' "${STAGED}/index.html" || {
    echo "could not add the staging noindex meta to index.html" >&2
    exit 1
  }
  DIST="${STAGED}"
fi

read -r BUCKET DIST_ID < <(
  packages/tooling/deployctl/bash/shared/read_ssm_facts.sh -o "${TARGET}" apex/bucket apex/distribution-id | paste -sd' ' -
)
[ "${BUCKET}" != NONE ] && [ "${DIST_ID}" != NONE ] || {
  echo "${TARGET} has no apex site facts — apply iac/websites for it first" >&2
  exit 1
}

echo "== hashed assets (immutable)"
aws s3 sync --only-show-errors "${DIST}/assets" "s3://${BUCKET}/${PREFIX}assets" --cache-control "public,max-age=31536000,immutable"

echo "== unhashed files"
aws s3 sync --only-show-errors "${DIST}" "s3://${BUCKET}/${PREFIX}" --exclude "assets/*" --exclude "index.html" --cache-control "no-cache"

echo "== index.html"
aws s3 cp --only-show-errors "${DIST}/index.html" "s3://${BUCKET}/${PREFIX}index.html" \
  --content-type "text/html; charset=utf-8" --cache-control "no-cache"

echo "== invalidate"
aws cloudfront create-invalidation --distribution-id "${DIST_ID}" --paths "/${PREFIX}*" --no-cli-pager >/dev/null

echo "published ${TARGET} marketing site to s3://${BUCKET}/${PREFIX} (distribution ${DIST_ID})"
