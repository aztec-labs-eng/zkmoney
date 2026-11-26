#!/usr/bin/env bash
# Releases the L1 observer of one environment through iac/oxide-periphery (its README, "Release one service"). It
# builds and pushes the image when the commit's tag is missing, then releases it by digest.
set -euo pipefail

cd "$(dirname "$0")/../.."
die() { echo "ERROR: $*" >&2; exit 1; }
[[ $# -eq 0 ]] || die 'usage: deploy_observer.sh'
: "${TARGET_ENVIRONMENT:?TARGET_ENVIRONMENT is required}"
: "${MAJOR_VERSION:?MAJOR_VERSION is required}"
: "${L1_OBSERVER_ECR_REPOSITORY:?L1_OBSERVER_ECR_REPOSITORY is required}"
[[ $TARGET_ENVIRONMENT =~ ^[a-z][a-z0-9-]*$ ]] || die "Invalid environment: ${TARGET_ENVIRONMENT}"
[[ $MAJOR_VERSION =~ ^[1-9][0-9]*$ ]] || die "Invalid major version: ${MAJOR_VERSION}"

for t in aws docker jq terraform; do
  command -v "$t" >/dev/null 2>&1 || die "${t} not found on PATH."
done

# shellcheck source=bash/lib/targets.sh
source bash/lib/targets.sh
target="$(periphery_target "$TARGET_ENVIRONMENT")" || die "No target deploys ${TARGET_ENVIRONMENT}."
account="$(jq -er .awsAccountId <<< "$target")"
region="$(jq -er .awsRegion <<< "$target")"
manifest_url="https://$(jq -er .oxidePeriphery.manifestCdnDomain <<< "$target")/manifest/v${MAJOR_VERSION}/${TARGET_ENVIRONMENT}/releases.json"

export AWS_REGION="$region" AWS_DEFAULT_REGION="$region" AWS_PAGER=""
caller="$(aws sts get-caller-identity --query Account --output text)"
[ "$caller" = "$account" ] || die "The AWS credentials select account ${caller}, not ${account}."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

bash bash/shared/build_service_image.sh l1-observer "$L1_OBSERVER_ECR_REPOSITORY" "$work/image.json"
digest=$(jq -er '.digest' "$work/image.json")
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || die "Invalid image digest: ${digest}"

# shellcheck source=bash/lib/periphery_root.sh
source bash/lib/periphery_root.sh
periphery_init
jq -n --arg digest "$digest" --arg manifest "$manifest_url" \
  '{l1_observer: {image_digest: $digest, manifest_url: $manifest}}' > "$work/release.tfvars.json"
periphery_plan "$work/release.tfvars.json" "$work/observer.tfplan" \
  'module.oxide_periphery.module.observer' 'aws_ssm_parameter.release["l1-observer"]'
periphery_apply "$work/observer.tfplan"
echo "The observer of ${TARGET_ENVIRONMENT} runs ${L1_OBSERVER_ECR_REPOSITORY}@${digest}."
