#!/usr/bin/env bash
# What every test command imports or runs against, made once before any runs (scripts/test-all.sh, the CI3
# bootstrap.sh): an installed checkout with the web dependency packages built (pnpm build:web-deps) goes in.
#
#   scripts/test-prepare.sh [log dir]    each step's log in the log dir (default .test-all/prepare)
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$ROOT/.test-all/prepare}
mkdir -p "$OUT"
cd "$ROOT"
failed=0
for pkg in front-core passkey-web; do
  [ -d "packages/$pkg/dist" ] || pnpm --dir "packages/$pkg" run build > "$OUT/build-$pkg.log" 2>&1 ||
    { echo "build of $pkg failed: $OUT/build-$pkg.log"; failed=1; }
done
# The Terraform CI pins (ci-infra.yml), fetched once into the checkout's cache.
TF_VERSION=1.10.5
TF_BIN="$ROOT/.test-all/bin/terraform-$TF_VERSION"
if [ ! -x "$TF_BIN/terraform" ]; then
  mkdir -p "$TF_BIN"
  curl -fsSL "https://releases.hashicorp.com/terraform/$TF_VERSION/terraform_${TF_VERSION}_linux_amd64.zip" -o "$TF_BIN/tf.zip" &&
    (cd "$TF_BIN" && unzip -oq tf.zip && rm tf.zip)
fi
# The web wallet E2E world snapshot and wallet build.
packages/web-wallet/scripts/e2e-light.sh --prepare > "$OUT/e2e-prepare.log" 2>&1 ||
  { echo "E2E prepare failed: $OUT/e2e-prepare.log"; failed=1; }
# Vitest's shared module cache clears itself when the lockfile changes, in whichever process sees the change first:
# every process at once would delete it under the others. One process checks it first.
(cd packages/passkey-web && node_modules/.bin/vitest list --filesOnly --experimental.fsModuleCache > /dev/null 2>&1) ||
  { echo "vitest's module cache check failed"; failed=1; }
# Why, in this output: a CI log is often all there is.
if [ "$failed" -ne 0 ]; then
  for log in "$OUT"/*.log; do
    printf '\n--- last lines of %s\n' "$log"
    tail -n 40 "$log"
  done
fi
exit $failed
