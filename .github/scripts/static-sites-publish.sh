#!/usr/bin/env bash
# Publish a package's dist using its existing static-site hosting facts. The optional third
# argument names the site in those facts; it defaults to the package's directory name.
set -euo pipefail
TARGET="${1:?target required}"
PACKAGE_PATH="${2:?package path required}"
case "$TARGET" in dev | staging | prod) ;; *) exit 1 ;; esac
DIST="${PACKAGE_PATH%/}/dist"
SITE="${3:-$(basename "${PACKAGE_PATH%/}")}"
[ -f "$DIST/index.html" ] || { echo "Missing build for $PACKAGE_PATH" >&2; exit 1; }
excludes=(--exclude 'assets/*' --exclude index.html)
json_files=()
for file in .well-known/webauthn .well-known/apple-app-site-association; do
  if [ -f "$DIST/$file" ]; then
    jq empty "$DIST/$file"
    json_files+=("$file")
    excludes+=(--exclude "$file")
  fi
done
expected="$(jq -r .awsAccountId "targets/$TARGET.json")"
[ "$(aws sts get-caller-identity --query Account --output text)" = "$expected" ] || {
  echo "Credentials do not match $TARGET" >&2; exit 1;
}
prefix="/obsidion/$TARGET/facts/static-sites/$SITE"
bucket="$(aws ssm get-parameter --name "$prefix/bucket" --query Parameter.Value --output text)"
distribution="$(aws ssm get-parameter --name "$prefix/distribution-id" --query Parameter.Value --output text)"
if [ -d "$DIST/assets" ]; then
  aws s3 sync --only-show-errors "$DIST/assets" "s3://$bucket/assets" --cache-control 'public,max-age=31536000,immutable'
fi
aws s3 sync --only-show-errors "$DIST" "s3://$bucket" --delete "${excludes[@]}" --cache-control 'public, max-age=0, must-revalidate'
for file in ${json_files[@]+"${json_files[@]}"}; do
  aws s3 cp --only-show-errors "$DIST/$file" "s3://$bucket/$file" --content-type application/json --cache-control 'public, max-age=0, must-revalidate'
done
# The docs serve each page's markdown beside it; label it so browsers show it as text.
aws s3 cp --only-show-errors --recursive "$DIST" "s3://$bucket" --exclude '*' --include '*.md' --content-type 'text/markdown; charset=utf-8' --cache-control 'public, max-age=0, must-revalidate'
aws s3 cp --only-show-errors "$DIST/index.html" "s3://$bucket/index.html" --content-type 'text/html; charset=utf-8' --cache-control 'public, max-age=0, must-revalidate'
aws cloudfront create-invalidation --distribution-id "$distribution" --paths '/*' --no-cli-pager >/dev/null
echo "Published $PACKAGE_PATH ($TARGET)"
