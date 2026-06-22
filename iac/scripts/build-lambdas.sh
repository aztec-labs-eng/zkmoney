#!/usr/bin/env bash
# Bundle Lambda handlers into deployable zips for the staging tier.
#
# Usage: build-lambdas.sh [name ...]   (no args = build all)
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
# external to keep bundles small (~50KB instead of ~5MB). jwk-probe also
# relies on this for its DynamoDB/ECS clients (the only reason it stays SDK-free
# and tiny). Its non-aws imports (@obsidion/oidc-jwks, @obsidion/core/constants)
# resolve to dist/, so build those leaves before invoking this for jwk-probe.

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

# Build only the requested names (no args = all). Mirrors the deploy
# workflow's per-lambda matrix so a single fan-out leg builds one zip.
FILTERS=("$@")
FILTER_COUNT="$#"

build_if() {
  local name="$1" entry="$2"
  if [ "$FILTER_COUNT" -eq 0 ] || printf '%s\n' "${FILTERS[@]}" | grep -qxF "$name"; then
    build_one "$name" "$entry"
  fi
}

build_if mailgun-deliver  packages/backend/email-registry/src/lambda/mailgun-deliver.ts
# OIDC oracle probe (Unit 5). SDK-free: no @aztec/*; bundles the stores +
# @obsidion/oidc-jwks. @aws-sdk/* stays external (runtime provides v3).
build_if jwk-probe        packages/backend/email-registry/src/probe/handler.ts

echo
echo "Built $(ls -1 "$OUT_DIR" | wc -l | tr -d ' ') zips in $OUT_DIR"
