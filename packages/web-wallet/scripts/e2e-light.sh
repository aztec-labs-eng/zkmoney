#!/usr/bin/env bash
# The web wallet E2E suite with every spec in its own in-process world (playwright.light.config.ts): no
# sandbox stack, no service process, no port.
#
#   scripts/e2e-light.sh [playwright args]     e.g. scripts/e2e-light.sh onboarding/smoke.spec.ts
#   scripts/e2e-light.sh --prepare             only the snapshot, harness, wallet build and browser
#   E2E_PREPARED=1 scripts/e2e-light.sh ...    only Playwright, over an earlier --prepare (one test per call)
#
# Generates the world snapshot once (E2E_WORLD_SNAPSHOT, default .test-all/e2e-world), builds the wallet against its
# placeholder profile when the sources changed, then runs Playwright with E2E_WORKERS workers.
set -euo pipefail
WALLET=$(cd "$(dirname "$0")/.." && pwd)
ROOT=$(cd "$WALLET/../.." && pwd)
SANDBOX_ENV="$ROOT/packages/tooling/sandbox-env"
export E2E_WORLD_SNAPSHOT=${E2E_WORLD_SNAPSHOT:-$ROOT/.test-all/e2e-world}

# Playwright's own Chromium, kept in the checkout unless PLAYWRIGHT_BROWSERS_PATH names one; fetched on first use.
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-$ROOT/.pw-browsers}

if [ -z "${E2E_PREPARED:-}" ]; then
if [ ! -f "$E2E_WORLD_SNAPSHOT/profile-placeholder.json" ]; then
  "$SANDBOX_ENV/scripts/e2e-world/prepare.sh"
  (cd "$SANDBOX_ENV" && pnpm exec tsx scripts/e2e-world/generate.ts "$E2E_WORLD_SNAPSHOT")
fi

# The specs import the harness from its dist (current after pnpm build:web-deps, WEB_DEPS_BUILT).
[ -n "${WEB_DEPS_BUILT:-}" ] || (cd "$ROOT/packages/e2e-harness" && pnpm build)

# The build bakes the placeholder profile, so one build serves every world; rebuilt only when its inputs change.
# The wallet build reads its workspace packages from their dist, so their sources are inputs too.
DEP_PACKAGES="core sdk front-core"
STAMP_KEY=$(cd "$WALLET" && { git ls-files -s src index.html vite.config.ts bakedConfigProfile.ts package.json;
  git diff HEAD -- src; for p in $DEP_PACKAGES; do git ls-files -s "../$p/src"; git diff HEAD -- "../$p/src";
    git ls-files -o --exclude-standard "../$p/src" | xargs -r cat; done
  cat "$E2E_WORLD_SNAPSHOT/profile-placeholder.json"
  # The repository's dependency patches (pnpm patchedDependencies).
  cat "$ROOT"/patches/*.patch
  # The spike's in-place patches to bundled dependencies (PXE, kv-store).
  cat "$ROOT"/node_modules/.pnpm/@aztec-labs+pxe@*/node_modules/@aztec-labs/pxe/dest/pxe.js \
    "$ROOT"/node_modules/.pnpm/@aztec-labs+kv-store@*/node_modules/@aztec-labs/kv-store/dest/sqlite-opfs/*.js
  } | sha256sum | cut -c1-16)
if [ "$(cat "$WALLET/dist/.e2e-light-stamp" 2>/dev/null)" != "$STAMP_KEY" ]; then
  # Not after pnpm build:web-deps (WEB_DEPS_BUILT, the CI3 bootstrap.sh): their dists are current, and a rebuild would
  # delete them under tests already running against them.
  [ -n "${WEB_DEPS_BUILT:-}" ] ||
    (cd "$ROOT" && pnpm $(for p in $DEP_PACKAGES; do printf -- '--filter @obsidion/%s ' "$p"; done) run build)
  ENV_SH=$(mktemp)
  (cd "$WALLET" && node --input-type=module -e '
    import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
    for (const [k, v] of Object.entries(e2eBuildEnv)) console.log(`export ${k}=${JSON.stringify(v)}`)' > "$ENV_SH")
  # shellcheck disable=SC1090
  (. "$ENV_SH" && cd "$WALLET" &&
    export VITE_CONFIG_PROFILE_URL=http://config.e2e.invalid/profiles/sandbox.json \
      E2E_BAKED_PROFILE_FILE="$E2E_WORLD_SNAPSHOT/profile-placeholder.json" VITE_PROVER_ENABLED=false &&
    # As `pnpm build`, whose own NODE_OPTIONS would drop the preload.
    { rm -r dist 2>/dev/null || true; } &&
    NODE_OPTIONS="--max-old-space-size=8192 --import $SANDBOX_ENV/scripts/e2e-world/bake-route.mjs" npx vite build --sourcemap hidden)
  rm -f "$ENV_SH"
  echo "$STAMP_KEY" > "$WALLET/dist/.e2e-light-stamp"
fi

# A browsers directory this user cannot write (an image's, as CI3's devbox) holds the pinned browsers already.
if [ -w "$PLAYWRIGHT_BROWSERS_PATH" ] || [ ! -e "$PLAYWRIGHT_BROWSERS_PATH" ]; then
  (cd "$WALLET" && npx playwright install chromium >/dev/null)
fi
fi
[ "${1:-}" = "--prepare" ] && exit 0

export CI=true VITE_PROVER_ENABLED=false
# The in-process services log through synchronous streams; at info that alone stalls a worker for seconds.
[ -n "${TEST_LOGS:-}" ] || export LOG_LEVEL="${LOG_LEVEL:-warn}"
cd "$WALLET" && exec npx playwright test -c playwright.light.config.ts "$@"
