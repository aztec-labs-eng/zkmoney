#!/usr/bin/env bash
# Pick the Noir cache role for this run and emit role= / bucket= for the AWS
# credentials step. Mirrors poolsFor() in s3-store.mjs: next writes trusted/, a
# pull request writes only its own pool, everything else reads trusted/.
#
# Emits empty values when the secrets or the bucket variable are unset, so the
# S3 tier stays off until iac/accounts/staging is applied. IAM enforces the same
# split regardless of what this picks.
#
# Usage: WRITE_ROLE=.. PR_ROLE=.. READ_ROLE=.. BUCKET=.. noir-cache-role.sh

set -euo pipefail

: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

role=""
case "${GITHUB_EVENT_NAME:-}" in
  pull_request | pull_request_target) role="${PR_ROLE:-}" ;;
  *)
    if [ "${GITHUB_REF:-}" = "refs/heads/next" ]; then
      role="${WRITE_ROLE:-}"
    else
      role="${READ_ROLE:-}"
    fi
    ;;
esac

bucket="${BUCKET:-}"
# Both or neither: a bucket without a role means every S3 call 403s mid-build,
# and a role without a bucket has nothing to address.
if [ -z "$role" ] || [ -z "$bucket" ]; then
  role=""
  bucket=""
  echo "::notice::Noir S3 cache off (role or bucket unset); using the runner-local store"
fi

{
  echo "role=${role}"
  echo "bucket=${bucket}"
} >> "${GITHUB_OUTPUT}"
