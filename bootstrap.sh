#!/usr/bin/env bash
# The repository's CI3 entry point (ci3/, a submodule). CI runs `./bootstrap.sh ci-fast` (or ci-full) on a build
# instance through ci.sh; the same commands run here. The Makefile orders the build steps, each a function below
# that restores its output from CI3's cache by a hash of its inputs or builds it, and queues each kind of test for
# CI3's test engine as soon as what it needs is built.
#
#   ./bootstrap.sh init        bring ci3 to its pinned commit; run before anything sources ci3
#   ./bootstrap.sh             install the workspace and build what the tests need (make build)
#   ./bootstrap.sh test_cmds   every test as a CI3 test command, a hash prefix then the command (--kind unit|chain|e2e)
#   ./bootstrap.sh test        build, then run every test through CI3's parallelize
#   ./bootstrap.sh ci-fast     as CI runs it: the build and the test engine at once (ci-full is the same for now)
#
# vendor/oxide is private: its submodule is fetched with OXIDE_PAT when set (CI passes it through CI3_PASS_ENV),
# else over the developer's own git credentials.

# Only ci3 here: vendor/oxide needs credentials, which deps fetches with.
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
# On CI, nargo's git dependencies are seeded into the checkout (nargo-seed.mjs); here they stay in ~/.nargo.
[ "${CI:-0}" -eq 1 ] && export NARGO_HOME=$root/.nargo-home
# The image's Playwright browsers, when it has them, are the ones @playwright/test is pinned to.
[ -d /opt/ms-playwright ] && export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
export E2E_WORLD_SNAPSHOT=$root/.test-all/e2e-world
# Set for the steps after web-deps (the Makefile orders them after it): its dists are current, so the E2E scripts
# leave them alone instead of rebuilding them under running tests.
export WEB_DEPS_BUILT=1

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
# patches, the root tsconfig, the vendored oxide pin and AZTEC_VERSION (package.json). Never a test file or a doc.
roots=('^bootstrap\.sh$' '^package\.json$' '^pnpm-lock\.yaml$' '^pnpm-workspace\.yaml$' '^patches/' '^tsconfig\.json$'
  '^vendor/oxide$')
not_inputs=('!^.*\.(test|spec)\.[cm]?[jt]sx?$' '!^.*\.md$')

# The packages pnpm build:web-deps builds, from its own --filter arguments: the web wallet's dependency closure.
function web_deps_dirs {
  local filters
  filters=$(node -p 'require("./package.json").scripts["build:web-deps"]' | grep -o -- "--filter '[^']*'" | tr -d "'")
  pnpm $filters list --depth -1 --json | node -e '
    const root = process.cwd() + "/"
    for (const p of JSON.parse(require("fs").readFileSync(0, "utf8"))) console.log(p.path.replace(root, ""))'
}
function web_deps_patterns {
  local d
  printf '%s\n' "${roots[@]}"
  for d in $(web_deps_dirs); do echo "^$d/"; done
  printf '%s\n' "${not_inputs[@]}"
}
# The E2E world reads every package but the web wallet's own (generate.ts runs the sandbox's services and deploys).
function e2e_world_patterns {
  printf '%s\n' "${roots[@]}" '^packages/' '!^packages/web-wallet(-desktop)?/' "${not_inputs[@]}"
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
  export WEB_DEPS_HASH E2E_HASH WALLET_DIST_HASH
  WEB_DEPS_HASH=$(hash_of web_deps_patterns)
  E2E_HASH=$(hash_of e2e_world_patterns)
  WALLET_DIST_HASH=$(hash_of wallet_dist_patterns)
}

### BUILD STEPS (Makefile targets) #####################################################################################
function init_oxide {
  [ "$(git submodule status vendor/oxide | cut -c1)" = " " ] && return
  if [ -n "${OXIDE_PAT:-}" ]; then
    # As .github/scripts/init-oxide-submodule.sh: HTTPS with the token as a header, never in a URL or a log.
    local auth
    auth=$(printf 'x-access-token:%s' "$OXIDE_PAT" | base64 | tr -d '\n')
    git -c "url.https://github.com/aztec-labs-eng/.insteadOf=git@github.com:aztec-labs-eng/" \
      -c "http.https://github.com/aztec-labs-eng/.extraheader=AUTHORIZATION: basic $auth" \
      submodule update --init --recursive vendor/oxide
  else
    git submodule update --init --recursive vendor/oxide
  fi
}

# The workspace: vendor/oxide, node_modules (CI3's cache, by the lockfile), and what the tests run against.
function deps {
  init_oxide
  "$ci3/npm_install_deps"
  scripts/test-prepare.sh tools vitest-cache
}

# The Aztec toolchain, only to compile what a cache lacks: a contract (contracts) or the two oxide test contracts (an
# E2E runtime miss). No test needs it. Under a lock, as those steps run side by side.
function toolchain {
  (
    flock 9
    [ "$(basename "$(readlink -f "$HOME/.aztec/current" 2>/dev/null)")" = "$AZTEC_VERSION" ] && exit 0
    # Without NARGO_HOME: the installer's noirup step installs under it, then runs noirup from ~/.nargo.
    env -u NARGO_HOME VERSION=$AZTEC_VERSION bash -i <(curl -sL "https://install.aztec.network/$AZTEC_VERSION")
  ) 9> /tmp/obsidion-aztec-install.lock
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

# The web wallet's dependency closure (pnpm build:web-deps): each package's dist, and the vendored oxide packages'
# outputs (packages/oxide-build), as .github/actions/build-dist-chain caches them.
function web_deps_outputs {
  local d
  for d in $(web_deps_dirs); do [ -d "$d/dist" ] && echo "$d/dist"; done
  echo vendor/oxide/l1-contracts/node_modules vendor/oxide/dist/l1_contracts
  echo vendor/oxide/yarn-project/l1-contracts/src/abis
  for d in oxide-lib-tee oxide-lib resolver-lib tee-enclave l1-contracts refund-proof oxide-client experiments \
    migration-lib; do
    echo "vendor/oxide/yarn-project/$d/dest"
  done
  for d in frozen_notes_refund frozen_deposits_refund unprocessed_deposit_refund; do
    [ -d "vendor/oxide/noir-projects/$d/target" ] && echo "vendor/oxide/noir-projects/$d/target"
  done
}
function build_web_deps {
  pnpm build:web-deps
}
function web_deps {
  cached web-deps "${WEB_DEPS_HASH:-$(hash_of web_deps_patterns)}" build_web_deps web_deps_outputs
}

# What the E2E world and its tests run: the vendored @oxide/noir-contracts.js and the two oxide test contracts it
# compiles, and the resolver's and relayer's runtime copies (scripts/e2e-world/prepare.sh).
function e2e_runtime_outputs {
  echo vendor/oxide/yarn-project/noir-contracts.js/dest vendor/oxide/yarn-project/node_modules/@aztec-labs/builder
  local p
  for p in passkey_test_account_contract name_notification_test_contract oxide_token_contract broadcaster_contract; do
    echo "vendor/oxide/noir-projects/$p/target"
  done
  echo packages/tooling/sandbox-env/resolver-service/runtime packages/tooling/sandbox-env/oxide-relayer/runtime
}
function build_e2e_runtime {
  toolchain
  packages/tooling/sandbox-env/scripts/e2e-world/prepare.sh
}
function e2e_runtime {
  cached e2e-runtime "${E2E_HASH:-$(hash_of e2e_world_patterns)}" build_e2e_runtime e2e_runtime_outputs
}

# The E2E world snapshot every E2E test restores (scripts/e2e-world/generate.ts).
function build_e2e_world {
  rm -rf "$E2E_WORLD_SNAPSHOT"
  (cd packages/tooling/sandbox-env && pnpm exec tsx scripts/e2e-world/generate.ts "$E2E_WORLD_SNAPSHOT")
}
function e2e_world_outputs {
  echo .test-all/e2e-world
}
function e2e_world {
  cached e2e-world "${E2E_HASH:-$(hash_of e2e_world_patterns)}" build_e2e_world e2e_world_outputs
}

# The web wallet built against the world's placeholder profile, and the E2E harness the specs import.
function build_wallet_dist {
  scripts/test-prepare.sh e2e
}
function wallet_dist_outputs {
  echo packages/web-wallet/dist
}
function wallet_dist {
  cached wallet-dist "${WALLET_DIST_HASH:-$(hash_of wallet_dist_patterns)}" build_wallet_dist wallet_dist_outputs
  # Over a restored dist, e2e-light.sh's --prepare finds its stamp current and only installs the browser, when it can.
  scripts/test-prepare.sh e2e
}

### TESTS ##############################################################################################################
# One hash for every test command: a test is rerun whenever anything in the repository changes. Narrower hashes, one
# per test's own inputs, are the next step. build_and_test takes it once, before any test runs (TEST_HASH).
function test_cmds {
  local hash=${TEST_HASH:-$(cache_content_hash '^')}
  scripts/test-cmds.sh "$@" | sed "s|^|$hash |"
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

# CPU, IO and memory stall percentages over the last 10s (some task waiting), and the dirty and writeback pages.
function pressure_line {
  local r=""
  for p in cpu io memory; do
    r+="$p=$(awk '/^some/ { sub("avg10=", "", $2); print $2 }' /proc/pressure/$p 2>/dev/null) "
  done
  echo "$r$(awk '/^(Dirty|Writeback):/ { sub(":", "", $1); printf "%s=%dM ", $1, $2 / 1024 }' /proc/meminfo)"
}
export -f pressure_line

### CLEANUP ON EXIT ####################################################################################################
function cleanup {
  set +e
  [ -n "${pressure_pid:-}" ] && kill -- -$pressure_pid &>/dev/null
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
  rm -f $test_cmds_file
  touch $test_cmds_file
  source scripts/test-env.sh
  # Every hash, before any test runs.
  export TEST_HASH=$(cache_content_hash '^')
  export_build_hashes
  # The host's pressure stall times and unwritten pages through the run, a line every 5s: a test that slows shows
  # what it waited on.
  setsid color_prefix "pressure" "while sleep 5; do pressure_line; done" &
  pressure_pid=$!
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
