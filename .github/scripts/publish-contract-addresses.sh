#!/usr/bin/env bash
# Publish the deployed-contract addresses for one registry slot, plus a latest.json pointer.
#
# Deliberately NOT immutable: a version is a slot, redeployed into under the same name, so
# `immutable` is a promise this upload breaks — it suppresses revalidation, so clients that
# believed it pinned dead addresses for a year. A short TTL is the honest header.
#
# Usage: S3_BUCKET=… SLOT_VERSION=… publish-contract-addresses.sh

set -euo pipefail

: "${S3_BUCKET:?S3_BUCKET must be set}"
: "${SLOT_VERSION:?SLOT_VERSION must be set}"

put() {
  aws s3 cp "$1" "s3://${S3_BUCKET}/addresses/$2" \
    --content-type application/json \
    --cache-control "public,max-age=60"
}

put packages/backend/address-registry/deployed-contracts.json "${SLOT_VERSION}.json"

jq -n --arg v "${SLOT_VERSION}" '{ version: $v }' > /tmp/latest.json
put /tmp/latest.json latest.json
