#!/usr/bin/env bash
# The repository's CI3 entry point (ci3/, a submodule). CI runs `./bootstrap.sh ci-fast` (or ci-full) on a build
# instance through ci.sh; the same commands run here. The Makefile orders the build steps, each a function below
# that restores its output from CI3's cache by a hash of its inputs or builds it, and queues each kind of test for
# CI3's test engine as soon as what it needs is built.
#
#   ./bootstrap.sh init        bring ci3 to its pinned commit; run before anything sources ci3
#   ./bootstrap.sh             install the workspace and build what the tests need (make build)
#   ./bootstrap.sh test_cmds   every test as a CI3 test command, a hash prefix then the command (--kind unit|chain|e2e|app)
#   ./bootstrap.sh test        build, then run every test through CI3's parallelize
#   ./bootstrap.sh ci-fast     as CI runs it: the build and the test engine at once (ci-full is the same for now)
#
# vendor/oxide and vendor/aztec-relay have SSH URLs: with OXIDE_PAT set, they are fetched over HTTPS (CI has no SSH key and
# passes the token through CI3_PASS_ENV), else over the developer's own git credentials.

# Only ci3 here: vendor/oxide and vendor/aztec-relay need an SSH key or a token, which deps fetches with.
repo=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
if [ "$(git -C "$repo" submodule status ci3 | cut -c1)" != " " ]; then
  git -C "$repo" submodule update --init --depth 1 --quiet ci3 >&2 || exit 1
fi
[ "${1:-}" = "init" ] && exit 0

source "$repo/ci3/source_bootstrap"

export DENOISE=${DENOISE:-1}
export MAKEFLAGS="-j${MAKE_JOBS:-$(get_num_cpus)}"
# The Aztec toolchain the contracts compile with, as `pnpm update-versions` pins it.
export AZTEC_VERSION=$(grep -m 1 '"update-versions":' package.json | grep -o -- "--newVersion [0-9a-zA-Z.-]*" |
  awk '{print $2}' | sed 's/^v//')
export test_cmds_file=/tmp/test_cmds
# The toolchain's bin, for a cache miss's compile.
export PATH=$HOME/.aztec/current/bin:$PATH
# On CI the guard stands in front of the toolchain: CI compiles no Noir (internal-docs/conventions/pinned-contracts.md).
if [ "${CI:-0}" -eq 1 ]; then
  export NOIR_COMPILE_GUARD_DIR=$root/.test-all/noir-compile-guard
  "$root/.github/scripts/install-noir-compile-guard.sh" "$NOIR_COMPILE_GUARD_DIR"
  export PATH=$NOIR_COMPILE_GUARD_DIR:$PATH
fi
# On CI, nargo's git dependencies are seeded into the checkout (nargo-seed.mjs); here they stay in ~/.nargo.
[ "${CI:-0}" -eq 1 ] && export NARGO_HOME=$root/.nargo-home
# Playwright's browsers: the image's, when it has them (the ones @playwright/test is pinned to), else the checkout's.
if [ -d /opt/ms-playwright ]; then
  export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
else
  export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-$root/.pw-browsers}
fi
export E2E_WORLD_SNAPSHOT=$root/.test-all/e2e-world
export V5_RUNNER_DIR=$root/.test-all/v5-runner

### CACHE ##############################################################################################################
# A build step's output: restored from CI3's cache entry <name>-<hash>, else built by the build function and uploaded
# as the paths the outputs function prints once it has built.
# Usage: cached <name> <hash> <build function> <outputs function>
function cached {
  local name=$1 hash=$2 build=$3 outputs=$4
  # Uncommitted changes to an input (here, never on CI): build, and leave the cache alone.
  if [ "$hash" = disabled-cache ]; then
    $build
    return
  fi
  # A hash that failed (CI3 refuses one whose inputs changed during the run) names no entry: never use it.
  if [[ ! "$hash" =~ ^[0-9a-f]{16}$ ]]; then
    echo_stderr "$name: no content hash ('$hash'); refusing the cache."
    exit 1
  fi
  if cache_download "$name-$hash.zst" "$root"; then
    echo "$name: restored $name-$hash"
    return
  fi
  $build
  cache_upload "$name-$hash.zst" $($outputs)
}

# Hash patterns (ci3/cache_content_hash: last match wins). What every build reads: the lockfile, the workspace, the
# patches, the root tsconfig, the vendored oxide and aztec-relay pins and AZTEC_VERSION (package.json). Never a test
# file or a doc.
roots=('^bootstrap\.sh$' '^package\.json$' '^pnpm-lock\.yaml$' '^pnpm-workspace\.yaml$' '^patches/' '^tsconfig\.json$'
  '^vendor/oxide$' '^vendor/aztec-relay$')
not_inputs=('!^.*\.(test|spec)\.[cm]?[jt]sx?$' '!^.*\.md$')
# A package's test/ directory, which no package build reads (each builds from src): test infrastructure, such as the
# light node, changes no package's dist. The E2E world's steps still read it.
not_built=('!^packages/([^/]+/)?[^/]+/test/')

# pnpm build:web-deps's own --filter arguments: the web wallet's dependency closure.
function web_deps_filters {
  node -p 'require("./package.json").scripts["build:web-deps"]' | grep -o -- "--filter '[^']*'" | tr -d "'"
}
# The packages pnpm build:web-deps builds.
function web_deps_dirs {
  pnpm $(web_deps_filters) list --depth -1 --json | node -e '
    const root = process.cwd() + "/"
    for (const p of JSON.parse(require("fs").readFileSync(0, "utf8"))) console.log(p.path.replace(root, ""))'
}
function web_deps_patterns {
  local d
  printf '%s\n' "${roots[@]}"
  for d in $(web_deps_dirs); do echo "^$d/"; done
  printf '%s\n' "${not_inputs[@]}" "${not_built[@]}"
}
# What packages/oxide-build and packages/aztec-relay-build build the vendored packages from: the pins and their own
# scripts.
function oxide_build_patterns {
  printf '%s\n' "${roots[@]}" '^packages/oxide-build/' '^packages/aztec-relay-build/' "${not_inputs[@]}"
}
# The E2E world reads every package but the web wallet's own (generate.ts runs the sandbox's services and deploys).
function e2e_world_patterns {
  printf '%s\n' "${roots[@]}" '^packages/' '!^packages/web-wallet(-desktop)?/' "${not_inputs[@]}"
}
# What e2e-runtime builds from (scripts/e2e-world/prepare.sh and aztec-relay-build's build:relayer): the vendored
# oxide and aztec-relay trees and the contract artifacts. A change elsewhere in packages/ reuses it.
function e2e_runtime_patterns {
  printf '%s\n' "${roots[@]}" '^packages/contracts/' '^packages/oxide-build/' '^packages/aztec-relay-build/' \
    '^packages/tooling/sandbox-env/(package\.json|scripts/e2e-world/prepare\.sh)' \
    "${not_inputs[@]}" "${not_built[@]}"
}
# The wallet build reads the world (its placeholder profile is baked in) and the web wallet's sources.
function wallet_dist_patterns {
  e2e_world_patterns
  printf '%s\n' '^packages/web-wallet/' '!^packages/web-wallet/(e2e|test)/' "${not_inputs[@]}"
}
function hash_of {
  local patterns
  mapfile -t patterns < <("$1")
  cache_content_hash "${patterns[@]}"
}
# Each build step's hash, taken once by build_and_test before any test runs: a test that writes a file under a
# pattern (a regenerated fixture) would otherwise change a later step's hash, which CI3 refuses mid-run.
function export_build_hashes {
  export OXIDE_BUILD_HASH WEB_DEPS_HASH E2E_RUNTIME_HASH E2E_HASH WALLET_DIST_HASH DESKTOP_DEPS_HASH V5_DEPS_HASH \
    APP_BUILDS_HASH
  DESKTOP_DEPS_HASH=$(hash_of desktop_deps_patterns)
  OXIDE_BUILD_HASH=$(hash_of oxide_build_patterns)
  WEB_DEPS_HASH=$(hash_of web_deps_patterns)
  E2E_RUNTIME_HASH=$(hash_of e2e_runtime_patterns)
  E2E_HASH=$(hash_of e2e_world_patterns)
  WALLET_DIST_HASH=$(hash_of wallet_dist_patterns)
  V5_DEPS_HASH=$(hash_of v5_deps_patterns)
  APP_BUILDS_HASH=$(hash_of app_builds_patterns)
}

### BUILD STEPS (Makefile targets) #####################################################################################
function init_oxide {
  [ "$(git submodule status vendor/oxide | cut -c1)$(git submodule status vendor/aztec-relay | cut -c1)" = "  " ] && return
  if [ -n "${OXIDE_PAT:-}" ]; then
    # As .github/scripts/init-oxide-submodule.sh: HTTPS with the token as a header, passed in git's environment, never
    # in a URL or an argument (CI's process log records every command's arguments).
    (
      export GIT_CONFIG_COUNT=2 \
        GIT_CONFIG_KEY_0=url.https://github.com/aztec-labs-eng/.insteadOf \
        GIT_CONFIG_VALUE_0=git@github.com:aztec-labs-eng/ \
        GIT_CONFIG_KEY_1=http.https://github.com/aztec-labs-eng/.extraheader \
        GIT_CONFIG_VALUE_1="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$OXIDE_PAT" | base64 | tr -d '\n')"
      git submodule update --init --recursive vendor/oxide
      git submodule update --init vendor/aztec-relay
    )
  else
    git submodule update --init --recursive vendor/oxide
    git submodule update --init vendor/aztec-relay
  fi
}

# The workspace and the tools the tests run: vendor/oxide, node_modules (CI3's cache, by the lockfile and .nvmrc), the
# Terraform CI pin, Playwright's browser, and vitest's module cache checked once.
function deps {
  init_oxide
  "$ci3/npm_install_deps" '^\.nvmrc$'
  # The Terraform pin ci-infra.yml uses, for the repository's Terraform check.
  local tf_version=1.10.5 tf_bin=$root/.test-all/bin/terraform-1.10.5
  if [ ! -x "$tf_bin/terraform" ]; then
    mkdir -p "$tf_bin"
    curl -fsSL "https://releases.hashicorp.com/terraform/$tf_version/terraform_${tf_version}_linux_amd64.zip" \
      -o "$tf_bin/tf.zip"
    (cd "$tf_bin" && unzip -oq tf.zip && rm tf.zip)
  fi
  # A browsers directory this user cannot write (an image's) holds the pinned browsers already.
  if [ -w "$PLAYWRIGHT_BROWSERS_PATH" ] || [ ! -e "$PLAYWRIGHT_BROWSERS_PATH" ]; then
    (cd packages/web-wallet && npx playwright install chromium)
  fi
  # Vitest's shared module cache clears itself when the lockfile changes, in whichever process sees the change first:
  # every test process at once would delete it under the others. One process checks it first.
  (cd packages/passkey-web && node_modules/.bin/vitest list --filesOnly --experimental.fsModuleCache > /dev/null)
}

# The desktop app's own npm install (not a workspace member), which its check and tests run against.
function desktop_deps_patterns {
  printf '%s\n' '^bootstrap\.sh$' '^\.nvmrc$' '^packages/web-wallet-desktop/package(-lock)?\.json$'
}
function build_desktop_deps {
  (cd packages/web-wallet-desktop &&
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --workspaces=false --no-audit --no-fund)
}
function desktop_deps_outputs {
  echo packages/web-wallet-desktop/node_modules
}
function desktop_deps {
  cached desktop-deps "${DESKTOP_DEPS_HASH:-$(hash_of desktop_deps_patterns)}" build_desktop_deps desktop_deps_outputs
}

# The Aztec toolchain: for a contract the pins lack (contracts), the v5 suite's local network (v5-deps) and the app e2e
# suites' anvil (app-deps). Under a lock, as those steps run side by side.
function toolchain {
  (
    flock 9
    [ "$(basename "$(readlink -f "$HOME/.aztec/current" 2>/dev/null)")" = "$AZTEC_VERSION" ] && exit 0
    # Without NARGO_HOME: the installer's noirup step installs under it, then runs noirup from ~/.nargo.
    env -u NARGO_HOME VERSION=$AZTEC_VERSION bash -i <(curl -sL "https://install.aztec.network/$AZTEC_VERSION")
  ) 9> /tmp/obsidion-aztec-install.lock
}
# The Makefile's toolchain target: on a full run, before contracts and oxide-build, so no forge runs while the
# installer's foundryup replaces it. A fast run (CI_FULL=0) needs no toolchain.
function toolchain_step {
  [ "${CI_FULL:-}" = 0 ] && return
  toolchain
}

# The compiled contracts. Each Noir package has its own key (.github/scripts/noir-cache.mjs); the store of every
# package's object is one CI3 cache entry named by their aggregate key, so a hit restores them all and a miss compiles
# only the packages the store lacks.
function contracts {
  local store=$root/.noir-store key restore
  key=$(node .github/scripts/noir-cache.mjs store-key)
  cache_download "$key.tar.gz" "$root" 2>/dev/null || true
  restore=$(node .github/scripts/noir-cache.mjs restore --store "$store")
  grep -v "=" <<< "$restore" >&2 || true
  grep -q '^all-hit=true$' <<< "$restore" && return
  toolchain
  node .github/scripts/nargo-seed.mjs build
  pnpm build-contracts $(sed -n 's/^exclude-args=//p' <<< "$restore")
  node .github/scripts/noir-cache.mjs save --store "$store"
  cache_upload "$key.tar.gz" .noir-store
}

# Each vendored oxide package's dest, as build-oxide-tee.mjs compiles it.
function oxide_dests {
  local d
  for d in oxide-lib-tee oxide-lib tee-enclave l1-contracts refund-proof oxide-client telemetry; do
    echo "vendor/oxide/yarn-project/$d/dest"
  done
}
# Each vendored aztec-relay package's dest, as build-aztec-relay.mjs compiles it.
function aztec_relay_dests {
  local d
  for d in l1-contracts relay-lib oxide; do
    echo "vendor/aztec-relay/yarn-project/$d/dest"
  done
}
# The vendored oxide packages the workspace imports (packages/oxide-build): the L1 contracts, their ABIs and the pinned
# Solidity repositories they compile against (.deps, which the forge suites read with no network), each
# package's dest, and the frozen-source refund circuits. Then the aztec-relay packages (packages/aztec-relay-build):
# the L1 contracts, their ABIs and each package's dest. They change only with the pins, so most runs restore them.
function oxide_build_outputs {
  local d
  echo vendor/oxide/l1-contracts/node_modules vendor/oxide/dist/l1_contracts
  echo vendor/oxide/l1-contracts/.deps
  echo vendor/oxide/yarn-project/l1-contracts/src/abis
  oxide_dests
  for d in frozen_notes_refund frozen_deposits_refund unprocessed_deposit_refund; do
    [ -d "vendor/oxide/noir-projects/$d/target" ] && echo "vendor/oxide/noir-projects/$d/target"
  done
  echo vendor/aztec-relay/dist/l1_contracts vendor/aztec-relay/yarn-project/l1-contracts/src/abis
  aztec_relay_dests
}
function build_oxide_build {
  # The frozen-source refund circuits from Oxide's pins, not stubbed: the two-rollup migration suite proves with them.
  OXIDE_REFUND_CIRCUITS=required pnpm --filter @obsidion/oxide-build build
  pnpm --filter @obsidion/aztec-relay-build build
}
function oxide_build {
  cached oxide-build "${OXIDE_BUILD_HASH:-$(hash_of oxide_build_patterns)}" build_oxide_build oxide_build_outputs
  # A restored dest keeps its build's mtimes, older than this checkout's sources. build-oxide-tee.mjs and
  # build-aztec-relay.mjs, which the E2E world's deploy runs again, compare the two, and would compile every dest once
  # more beside the tests.
  find $(oxide_dests) $(aztec_relay_dests) -type f -exec touch {} +
}

# The web wallet's dependency closure (pnpm build:web-deps) but oxide-build and aztec-relay-build, a target of their
# own: each package's dist.
function web_deps_outputs {
  local d
  for d in $(web_deps_dirs); do [ -d "$d/dist" ] && echo "$d/dist"; done
  # The ABIs that @obsidion/l1-contracts' build generates from its forge output: consumers typecheck its source.
  echo packages/l1-contracts/src/abis
  # The forge output itself: l1-deployer's unit tests derive addresses from its artifacts, such as FPCFunderDAI's.
  echo packages/l1-contracts/solidity/out
}
function build_web_deps {
  pnpm $(web_deps_filters) --filter '!@obsidion/oxide-build' --filter '!@obsidion/aztec-relay-build' -r --if-present \
    run build
}
function web_deps {
  cached web-deps "${WEB_DEPS_HASH:-$(hash_of web_deps_patterns)}" build_web_deps web_deps_outputs
}

# What the E2E world and its tests run: the vendored @oxide/noir-contracts.js and the oxide test contract it extracts
# from Oxide's pins (scripts/e2e-world/prepare.sh), and aztec-relay's relayer with the RelayLedger bindings it reads
# (aztec-relay-build's build:relayer).
function e2e_runtime_outputs {
  local yp njs
  for yp in vendor/oxide/yarn-project vendor/aztec-relay/yarn-project; do
    njs=$yp/noir-contracts.js
    # Everything its codegen writes: the artifacts dest imports, the generated sources and the cache, not just dest.
    echo $njs/dest $njs/artifacts $njs/src $njs/codegenCache.json
    echo $yp/node_modules/@aztec-labs/builder
  done
  local p
  for p in passkey_test_account_contract oxide_token_contract broadcaster_contract; do
    echo "vendor/oxide/noir-projects/$p/target"
  done
  echo vendor/aztec-relay/noir-projects/relay_ledger_contract/target
  echo vendor/aztec-relay/yarn-project/relayer/dest
}
function build_e2e_runtime {
  packages/tooling/sandbox-env/scripts/e2e-world/prepare.sh
  pnpm --filter @obsidion/aztec-relay-build build:relayer
}
function e2e_runtime {
  cached e2e-runtime "${E2E_RUNTIME_HASH:-$(hash_of e2e_runtime_patterns)}" build_e2e_runtime e2e_runtime_outputs
  # As in oxide_build: a restored dest is older than this checkout's sources, and build-aztec-relay.mjs would compile
  # it again beside the tests.
  find vendor/aztec-relay/yarn-project/noir-contracts.js/dest vendor/aztec-relay/yarn-project/relayer/dest \
    -type f -exec touch {} +
}

# The packages of the E2E world's resolver that web-deps does not build. The world runs the resolver from its source,
# which reads them from their dist.
e2e_world_packages=(packages/resolver-lib packages/resolver-proof)
# The E2E world snapshot every E2E test restores (scripts/e2e-world/generate.ts).
function build_e2e_world {
  local state p
  state=$(mktemp -d)
  rm -rf "$E2E_WORLD_SNAPSHOT"
  for p in "${e2e_world_packages[@]}"; do (cd "$p" && pnpm run build); done
  # The deploys' own generated files (.env.sandbox, manifest, deployer state), apart from a developer's sandbox.
  (cd packages/tooling/sandbox-env &&
    SANDBOX_STATE_ROOT=$state pnpm exec tsx scripts/e2e-world/generate.ts "$E2E_WORLD_SNAPSHOT")
  rm -rf "$state"
}
function e2e_world_outputs {
  echo .test-all/e2e-world
  printf '%s/dist\n' "${e2e_world_packages[@]}"
}
function e2e_world {
  cached e2e-world "${E2E_HASH:-$(hash_of e2e_world_patterns)}" build_e2e_world e2e_world_outputs
}

# The other web apps' production builds. Nothing here reads them; a bundle that does not build fails here, not in its
# deploy.
app_dirs=(packages/auth-web packages/docs packages/marketing-web)
function app_builds_patterns {
  web_deps_patterns
  printf '^%s/\n' "${app_dirs[@]}"
  printf '%s\n' "${not_inputs[@]}" "${not_built[@]}"
}
function build_app_builds {
  local d
  for d in "${app_dirs[@]}"; do (cd "$d" && pnpm run build); done
}
function app_builds_outputs {
  printf '%s/dist\n' "${app_dirs[@]}"
}
function app_builds {
  cached app-builds "${APP_BUILDS_HASH:-$(hash_of app_builds_patterns)}" build_app_builds app_builds_outputs
}

# The v5 migration suite's inputs (ci-full), fetched here because its container gets no token: the published
# v5 bundle (generation-v5's dist, with the workflow's GITHUB_TOKEN or a developer's GH_TOKEN), and Oxide's pinned v5
# source runner (with OXIDE_PAT). The suite also starts a local network, so it needs the toolchain on any run.
function v5_deps_patterns {
  printf '%s\n' "${roots[@]}" '^packages/generation-v5/' '^packages/core/src/types/sourceGeneration\.ts$' \
    '^packages/migration-lib/migration/sources\.json$'
}
# A commit that changes the bundle inputs starts ci-generation-v5 beside this run. On a push it publishes the new bundle
# about 12 minutes in. A PR's bundle is published only once main has it, so a PR run takes the bundle that its own
# commit's ci-generation-v5 run built and kept as an artifact. So a CI run waits, up to 30 minutes, while that commit's
# ci-generation-v5 run is unfinished; fetch.mjs exits 2 while the bundle is absent.
function v5_bundle_building {
  curl -fsS -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$GITHUB_REPOSITORY/actions/workflows/ci-generation-v5.yml/runs?head_sha=$(git rev-parse HEAD)" |
    node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () =>
      process.exit(JSON.parse(s).workflow_runs.some((r) => r.status !== "completed") ? 0 : 1))'
}
function fetch_v5_bundle {
  local deadline=$((SECONDS + 1800)) code building
  while true; do
    # Checked before the fetch, so a run that finishes in between still has its bundle fetched.
    building=0
    if [ "${CI:-0}" = 1 ] && [ "$SECONDS" -lt "$deadline" ] && v5_bundle_building; then
      building=1
    fi
    code=0
    (cd packages/generation-v5 && node scripts/fetch.mjs) || code=$?
    if [ "$code" = 2 ] && [ -n "${PR_NUMBER:-}" ]; then
      code=0
      (cd packages/generation-v5 && node scripts/fetch.mjs --run "$(git rev-parse HEAD)") || code=$?
      # Out of CI3's cache, which then holds only published bundles: a push to main fetches the bundle it publishes.
      if [ "$code" = 0 ]; then export NO_CACHE_UPLOAD=1; fi
    fi
    if [ "$code" -ne 2 ] || [ "$building" = 0 ]; then
      return "$code"
    fi
    echo_stderr "Waiting for ci-generation-v5 to build the bundle..."
    sleep 60
  done
}
function build_v5_deps {
  fetch_v5_bundle
  local fetch="import(\"$root/packages/front-core/test/e2e/metadataMigration/v5Runner.ts\")"
  fetch+='.then((m) => m.downloadPinnedV5Runner(process.argv[1]))'
  # Through sandbox-env's tsx, a dependency of that package (front-core has none).
  GH_TOKEN=${OXIDE_PAT:-${GH_TOKEN:-}} pnpm --filter @obsidion/sandbox-env exec tsx -e "$fetch" "$V5_RUNNER_DIR"
}
function v5_deps_outputs {
  echo packages/generation-v5/dist .test-all/v5-runner
}
function v5_deps {
  toolchain
  cached v5-deps "${V5_DEPS_HASH:-$(hash_of v5_deps_patterns)}" build_v5_deps v5_deps_outputs
}

# The app e2e suites' anvil, from the Aztec toolchain, and Oxide's bridge e2e harness. The harness reads the generated
# @oxide/noir-contracts.js, so it builds after e2e-runtime.
function app_deps {
  toolchain
  pnpm --filter @obsidion/oxide-build run build:e2e-harness
}

# The web wallet built against the world's placeholder profile, which the build bakes in, so one build serves every
# world. Read from its workspace packages' dists (web-deps).
function build_wallet_dist {
  local env_sh
  env_sh=$(mktemp)
  (cd packages/web-wallet && node --input-type=module -e '
    import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
    for (const [k, v] of Object.entries(e2eBuildEnv)) console.log(`export ${k}=${JSON.stringify(v)}`)' > "$env_sh")
  # shellcheck disable=SC1090
  local bake_route=$root/packages/tooling/sandbox-env/scripts/e2e-world/bake-route.mjs
  (. "$env_sh" && cd packages/web-wallet &&
    export VITE_CONFIG_PROFILE_URL=http://config.e2e.invalid/profiles/sandbox.json \
      E2E_BAKED_PROFILE_FILE="$E2E_WORLD_SNAPSHOT/profile-placeholder.json" VITE_PROVER_ENABLED=false &&
    # As `pnpm build`, whose own NODE_OPTIONS would drop the preload.
    NODE_OPTIONS="--max-old-space-size=8192 --import $bake_route" npx vite build --sourcemap hidden)
  rm -f "$env_sh"
}
function wallet_dist_outputs {
  echo packages/web-wallet/dist
}
function wallet_dist {
  cached wallet-dist "${WALLET_DIST_HASH:-$(hash_of wallet_dist_patterns)}" build_wallet_dist wallet_dist_outputs
}

### TESTS ##############################################################################################################
# One hash for every test command: a test is rerun whenever anything in the repository changes. Narrower hashes, one
# per test's own inputs, are the next step. build_and_test takes it once, before any test runs (TEST_HASH).
function test_cmds {
  local hash=${TEST_HASH:-$(cache_content_hash '^')}
  # A line that starts with ':' carries CI3's variables, which go on the hash.
  scripts/test-cmds.sh "$@" | sed -E "s|^:|$hash:|;t;s|^|$hash |"
}

function build {
  echo_header "build"
  make build
}

function test {
  echo_header "test"
  source scripts/test-env.sh
  test_cmds | filter_test_cmds | parallelize
}

### NODE.JS ############################################################################################################
# The .nvmrc release first on the PATH (scripts/node-env.sh), from CI3's cache after the first run downloads it.
function node_patterns {
  echo '^\.nvmrc$'
}
function node_outputs {
  echo ".test-all/node-v$(cat .nvmrc)"
}
function node_download {
  source scripts/node-env.sh
}
if [ "$(node --version 2>/dev/null)" != "v$(cat .nvmrc)" ] && [ ! -x "$(node_outputs)/bin/node" ]; then
  cached "node-$(uname -s)-$(uname -m)" "$(hash_of node_patterns)" node_download node_outputs >&2
fi
source scripts/node-env.sh

### CLEANUP ON EXIT ####################################################################################################
function cleanup {
  set +e
  if [ -n "${test_engine_pid:-}" ]; then
    kill -SIGTERM -- -$test_engine_pid &>/dev/null
    wait $test_engine_pid
    test_engine_pid=
  fi
  if [ -n "${make_pid:-}" ]; then
    kill -SIGTERM $make_pid &>/dev/null
    wait $make_pid
    make_pid=
  fi
}
trap cleanup EXIT

# The build and CI3's test engine at once: each Makefile *-tests target appends its commands as soon as what they
# need is built, and the engine runs them as they arrive. Whichever fails first ends both.
function build_and_test {
  echo_header "build and test"
  # CI3's test engine lists every test that ran longer than this as slow.
  export SLOW_TEST_SECONDS=180
  rm -f $test_cmds_file
  touch $test_cmds_file
  source scripts/test-env.sh
  # Every hash, before any test runs.
  export TEST_HASH=$(cache_content_hash '^')
  export_build_hashes
  # In its own process group, which cleanup terminates.
  setsid color_prefix "test-engine" "denoise \"test_engine $test_cmds_file\"" &
  test_engine_pid=$!
  make ${1:-fast} &
  make_pid=$!
  while [ -n "$make_pid" ] || [ -n "$test_engine_pid" ]; do
    # Success only for the build or the tests; a failure is an exit, and cleanup ends the other.
    wait -p finished -n $make_pid $test_engine_pid &>/dev/null
    if [ "$finished" == "$make_pid" ]; then
      make_pid=
      # Every test is queued: the engine stops at the end of the file.
      echo STOP >> $test_cmds_file
    fi
    [ "$finished" == "$test_engine_pid" ] && test_engine_pid=
  done
}

case "$cmd" in
  "")
    build
    ;;
  ci-fast|ci-full)
    export CI=1
    export USE_TEST_CACHE=1
    export CI_FULL=$([ "$cmd" = ci-full ] && echo 1 || echo 0)
    build_and_test ${cmd#ci-}
    ;;
  *)
    default_cmd_handler "$@"
    ;;
esac
