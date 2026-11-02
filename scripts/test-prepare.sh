#!/usr/bin/env bash
# What every test command imports or runs against, made once before any runs: an installed checkout with the web
# dependency packages built (pnpm build:web-deps) goes in. scripts/test-all.sh runs every step; the CI3 Makefile runs
# tools and vitest-cache in its deps target and builds the E2E prerequisites as targets of their own.
#
#   scripts/test-prepare.sh [step...]   these steps in order (default: dist tools vitest-cache e2e)
#
# Each step's log goes to TEST_PREPARE_LOGS (default .test-all/prepare), and its last lines to this output when it
# fails: a CI log is often all there is.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${TEST_PREPARE_LOGS:-$ROOT/.test-all/prepare}
mkdir -p "$OUT"
cd "$ROOT"
failed=0

# A step's command, with its output in $OUT/<name>.log.
step() {
  local name=$1
  shift
  "$@" > "$OUT/$name.log" 2>&1 && return
  failed=1
  printf '%s failed: %s\n--- last lines\n' "$name" "$OUT/$name.log"
  tail -n 40 "$OUT/$name.log"
}

# The packages the unit tests import from their dist, when pnpm build:web-deps has not built them.
dist() {
  local pkg
  for pkg in front-core passkey-web; do
    [ -d "packages/$pkg/dist" ] || pnpm --dir "packages/$pkg" run build || return
  done
}

# The Terraform CI pins (ci-infra.yml), fetched once into the checkout's cache.
tools() {
  local version=1.10.5 bin="$ROOT/.test-all/bin/terraform-1.10.5"
  [ -x "$bin/terraform" ] && return
  mkdir -p "$bin"
  curl -fsSL "https://releases.hashicorp.com/terraform/$version/terraform_${version}_linux_amd64.zip" -o "$bin/tf.zip" &&
    (cd "$bin" && unzip -oq tf.zip && rm tf.zip)
}

# Vitest's shared module cache clears itself when the lockfile changes, in whichever process sees the change first:
# every process at once would delete it under the others. One process checks it first.
vitest_cache() {
  (cd packages/passkey-web && node_modules/.bin/vitest list --filesOnly --experimental.fsModuleCache > /dev/null)
}

# The web wallet E2E world snapshot and wallet build.
e2e() {
  packages/web-wallet/scripts/e2e-light.sh --prepare
}

for s in ${*:-dist tools vitest-cache e2e}; do
  case "$s" in
    dist) step dist dist ;;
    tools) step tools tools ;;
    vitest-cache) step vitest-cache vitest_cache ;;
    e2e) step e2e-prepare e2e ;;
    *) echo "unknown step: $s" >&2; exit 1 ;;
  esac
done
exit $failed
