#!/usr/bin/env bash
# Bundle Lambda handlers into deployable zips for the staging tier.
#
# Output: iac/dist/lambdas/<name>.zip (gitignored).
# Consumers:
#   - deploy-lambdas-staging.yml uses `aws lambda update-function-code
#     --zip-file fileb://...` to roll the deployed function.
#   - iac/envs/staging/terraform.tfvars (optionally) point at the same
#     paths so `terraform apply` consumes the freshly-built code instead
#     of iac/scripts/lambda-stub.zip.
#
# Node 20 Lambda runtime ships AWS SDK v3, so @aws-sdk/* is marked
# external to keep bundles small (~50KB instead of ~5MB).

set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
OUT_DIR="$ROOT/iac/dist/lambdas"
ESBUILD_VERSION="${ESBUILD_VERSION:-0.24.0}"

cd "$ROOT"
mkdir -p "$OUT_DIR"

esbuild() {
  # `pnpm dlx` to keep workspace deps clean. Pinned so a publish doesn't
  # shift bundle behavior between CI runs.
  pnpm dlx "esbuild@$ESBUILD_VERSION" "$@"
}

build_one() {
  local name="$1"
  local entry="$2"
  local stage
  stage="$(mktemp -d)"
  trap 'rm -rf "$stage"' RETURN

  echo "==> $name  ($entry)"
  esbuild "$entry" \
    --bundle \
    --platform=node \
    --target=node22 \
    --format=cjs \
    --outfile="$stage/index.js" \
    --external:@aws-sdk/* \
    --external:aws-sdk \
    --sourcemap=inline \
    --log-level=warning

  ( cd "$stage" && zip -q "$OUT_DIR/$name.zip" index.js )
  printf "    %s (%s)\n" "$OUT_DIR/$name.zip" "$(du -h "$OUT_DIR/$name.zip" | cut -f1)"
}

build_one paylink-get      packages/backend/paylinkStorage/src/lambda/get.ts
build_one paylink-store    packages/backend/paylinkStorage/src/lambda/store.ts
build_one mailgun-deliver  packages/backend/email-registry/src/lambda/mailgun-deliver.ts

echo
echo "Built $(ls -1 "$OUT_DIR" | wc -l | tr -d ' ') zips in $OUT_DIR"
