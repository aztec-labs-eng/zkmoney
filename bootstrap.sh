#!/usr/bin/env bash
set -euo pipefail

if (( $# > 0 )) && { (( $# != 1 )) || [[ "$1" != --release ]]; }; then
  printf 'Usage: %s [--release]\n' "$0" >&2
  exit 2
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
pnpm install --frozen-lockfile
pnpm build

if [[ "${1-}" == --release ]]; then
  bucket=zkmoney-dev-mobile
  aws s3api head-bucket --bucket "$bucket" --expected-bucket-owner 537528034684 --region eu-west-2
  aws s3 sync dist/ "s3://$bucket/" --region eu-west-2 --exclude index.html --cache-control no-cache --only-show-errors
  aws s3 cp dist/index.html "s3://$bucket/index.html" --region eu-west-2 --cache-control no-cache --only-show-errors
fi
