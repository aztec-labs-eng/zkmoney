#!/usr/bin/env bash
# Bootstrap the S3 bucket that backs a per-tier Terraform state file.
#
# The state bucket can't live in TF state — chicken-and-egg — so we
# provision it out-of-band, idempotently, via the AWS CLI. This script
# is the one-time-per-tier setup that runs before `terraform init`.
#
# Tier bucket names (injected into iac/deployment at init — see its README):
#   dev      → zkmoney-tfstate-dev
#   staging  → obsidion-tfstate-staging
#   prod     → obsidion-tfstate-prod
#
# Usage:
#   ./iac/scripts/bootstrap-tfstate.sh <bucket-name> [region] [--account <id>]
#
# Defaults: region eu-west-2 (matches every tier's backend.tf today).
# --account <id> aborts unless the caller's account matches — guards against
# bootstrapping a bucket in the wrong account (e.g. prod vs staging).
#
# Idempotent — re-running is a no-op if the bucket already exists with
# the expected configuration. Safe to run as part of disaster-recovery
# rebuilds.
#
# What this script provisions:
#   1. The S3 bucket itself, in the requested region.
#   2. Block-all-public-access (TF state contains every secret ARN,
#      every account ID, every resource name — never public).
#   3. SSE-S3 default encryption at the bucket level (defense in depth;
#      `encrypt = true` in backend.tf gives client-side encryption too).
#   4. Versioning enabled (lets you roll back a corrupted state file via
#      `aws s3api list-object-versions` + restore).
#   5. NO DynamoDB lock table — backend.tf uses `use_lockfile = true`,
#      which leans on S3 conditional writes (TF 1.10+) instead.

set -euo pipefail

EXPECTED_ACCOUNT_ID="${EXPECTED_ACCOUNT_ID:-}"
POSITIONAL=()
while [ $# -gt 0 ]; do
  case "$1" in
    --account) EXPECTED_ACCOUNT_ID="$2"; shift 2 ;;
    --account=*) EXPECTED_ACCOUNT_ID="${1#*=}"; shift ;;
    -*) echo "unknown flag: $1" >&2; exit 1 ;;
    *) POSITIONAL+=("$1"); shift ;;
  esac
done
BUCKET="${POSITIONAL[0]:-}"
REGION="${POSITIONAL[1]:-eu-west-2}"

if [ -z "$BUCKET" ]; then
  echo "Usage: $0 <bucket-name> [region] [--account <id>]" >&2
  exit 1
fi

if ! command -v aws >/dev/null; then
  echo "::error::missing aws CLI" >&2
  exit 1
fi

# Account guard: abort if --account was passed and the caller's account doesn't
# match — prevents bootstrapping the bucket in the wrong account.
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
if [ -n "$EXPECTED_ACCOUNT_ID" ] && [ "$ACCOUNT_ID" != "$EXPECTED_ACCOUNT_ID" ]; then
  echo "::error::caller account $ACCOUNT_ID != expected $EXPECTED_ACCOUNT_ID — aborting" >&2
  exit 1
fi

echo "==> Bootstrapping TF state bucket: $BUCKET (region: $REGION, account: $ACCOUNT_ID)"

# 1. Create the bucket if missing.
if aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  echo "    bucket exists — skipping create"
else
  echo "    creating bucket..."
  # us-east-1 is special: create-bucket rejects --create-bucket-configuration.
  if [ "$REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" >/dev/null
  else
    aws s3api create-bucket \
      --bucket "$BUCKET" \
      --region "$REGION" \
      --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
  fi
  echo "    created"
fi

# 2. Block ALL public access. Bucket holds every secret ARN — never public.
echo "    enforcing public-access block..."
aws s3api put-public-access-block \
  --bucket "$BUCKET" \
  --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true \
  >/dev/null

# 3. SSE-S3 default encryption (AES256). State is also encrypted
# client-side via backend.tf's `encrypt = true`; bucket-side is defense
# in depth. KMS-managed encryption is a future bump — SSE-S3 is fine to
# start.
echo "    enabling SSE-S3..."
aws s3api put-bucket-encryption \
  --bucket "$BUCKET" \
  --server-side-encryption-configuration '{
    "Rules": [{
      "ApplyServerSideEncryptionByDefault": { "SSEAlgorithm": "AES256" },
      "BucketKeyEnabled": true
    }]
  }' >/dev/null

# 4. Versioning. Required for safe disaster recovery — without it, a bad
# `terraform apply` can clobber the only copy of the state file.
echo "    enabling versioning..."
aws s3api put-bucket-versioning \
  --bucket "$BUCKET" \
  --versioning-configuration Status=Enabled >/dev/null

# 5. Ownership controls — disable ACLs entirely. Reduces the surface for
# accidentally-public objects via legacy ACL APIs.
echo "    enforcing bucket-owner ownership..."
aws s3api put-bucket-ownership-controls \
  --bucket "$BUCKET" \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]' >/dev/null

# 6. Tag the bucket so we can attribute spend + filter in console.
echo "    tagging..."
aws s3api put-bucket-tagging \
  --bucket "$BUCKET" \
  --tagging "TagSet=[
    {Key=project,Value=obsidion-wallet},
    {Key=managedBy,Value=bootstrap-tfstate.sh},
    {Key=purpose,Value=terraform-state}
  ]" >/dev/null

echo
echo "Bucket ready: s3://$BUCKET (region $REGION)"
echo
echo "Next: cd iac/deployment && terraform init with this tier's -backend-config args (see its README)"
