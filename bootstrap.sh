#!/usr/bin/env bash
# The repository's CI3 entry point (ci3/, a submodule). CI runs `./bootstrap.sh ci-fast` (or ci-full) on a build
# instance through ci.sh; the same commands run here.
#
#   ./bootstrap.sh init        bring ci3 to its pinned commit; run before anything sources ci3
#   ./bootstrap.sh             install the workspace and build what the tests import
#   ./bootstrap.sh test_cmds   every test as a CI3 test command: a hash prefix, then the command
#   ./bootstrap.sh test        build, then run every test through CI3's test engine
#   ./bootstrap.sh ci-fast     as CI runs it (ci-full is the same for now)
#
# vendor/oxide is private: its submodule is fetched with OXIDE_PAT when set (CI passes it through CI3_PASS_ENV),
# else over the developer's own git credentials.

# Only ci3 here: vendor/oxide needs credentials, which build fetches with.
repo=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
if [ "$(git -C "$repo" submodule status ci3 | cut -c1)" != " " ]; then
  git -C "$repo" submodule update --init --depth 1 --quiet ci3 >&2 || exit 1
fi
[ "${1:-}" = "init" ] && exit 0

source "$repo/ci3/source_bootstrap"

export DENOISE=${DENOISE:-1}
# The Aztec toolchain the contracts compile with, as `pnpm update-versions` pins it.
export AZTEC_VERSION=$(grep -m 1 '"update-versions":' package.json | grep -o -- "--newVersion [0-9a-zA-Z.-]*" |
  awk '{print $2}' | sed 's/^v//')
export test_cmds_file=/tmp/test_cmds
# The toolchain's bin, for the build and for every test command (the test engine starts before the build installs it).
export PATH=$HOME/.aztec/current/bin:$PATH
# On CI, nargo's git dependencies are seeded into the checkout (nargo-seed.mjs); here they stay in ~/.nargo.
[ "${CI:-0}" -eq 1 ] && export NARGO_HOME=$root/.nargo-home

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

# The Aztec toolchain: a contract cache miss compiles with it, and so does the E2E world's prepare (two oxide test
# contracts it compiles itself).
function install_aztec {
  [ "$(basename "$(readlink -f "$HOME/.aztec/current" 2>/dev/null)")" = "$AZTEC_VERSION" ] && return
  # Without NARGO_HOME: the installer's noirup step installs under it, then runs noirup from ~/.nargo.
  env -u NARGO_HOME VERSION=$AZTEC_VERSION bash -i <(curl -sL "https://install.aztec.network/$AZTEC_VERSION")
}

# The compiled contracts. Each Noir package has its own key (.github/scripts/noir-cache.mjs); the store of every
# package's object is one CI3 cache entry named by their aggregate key, so a hit restores them all and a miss compiles
# only the packages the store lacks.
function build_contracts {
  local store=$root/.noir-store key restore
  key=$(node .github/scripts/noir-cache.mjs store-key)
  cache_download "$key.tar.gz" "$root" 2>/dev/null || true
  restore=$(node .github/scripts/noir-cache.mjs restore --store "$store")
  grep -v "=" <<< "$restore" >&2 || true
  grep -q '^all-hit=true$' <<< "$restore" && return
  node .github/scripts/nargo-seed.mjs build
  pnpm build-contracts $(sed -n 's/^exclude-args=//p' <<< "$restore")
  node .github/scripts/noir-cache.mjs save --store "$store"
  cache_upload "$key.tar.gz" .noir-store
}

function build {
  echo_header "build"
  init_oxide
  "$ci3/npm_install_deps"
  install_aztec
  build_contracts
  pnpm build:web-deps
  # The image's Playwright browsers, when it has them, are the ones @playwright/test is pinned to.
  [ -d /opt/ms-playwright ] && export PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
  scripts/test-prepare.sh
}

# One hash for every test command: a test is rerun whenever anything in the repository changes. Narrower hashes, one
# per test's own inputs, are the next step.
function test_cmds {
  local hash
  hash=$(cache_content_hash '^')
  scripts/test-cmds.sh "$@" | sed "s|^|$hash |"
}

function test {
  echo_header "test"
  source scripts/test-env.sh
  test_cmds | filter_test_cmds | parallelize
}

### CLEANUP ON EXIT ####################################################################################################
function cleanup {
  set +e
  if [ -n "${test_engine_pid:-}" ]; then
    kill -SIGTERM -- -$test_engine_pid &>/dev/null
    wait $test_engine_pid
    test_engine_pid=
  fi
}
trap cleanup EXIT

# The build, then every test under CI3's test engine, which runs the commands as they are appended.
function build_and_test {
  echo_header "build and test"
  rm -f $test_cmds_file
  touch $test_cmds_file
  source scripts/test-env.sh
  # In its own process group, which cleanup terminates.
  setsid color_prefix "test-engine" "denoise \"test_engine $test_cmds_file\"" &
  test_engine_pid=$!
  build
  test_cmds | filter_test_cmds >> $test_cmds_file
  echo STOP >> $test_cmds_file
  wait $test_engine_pid
  test_engine_pid=
}

case "$cmd" in
  "")
    build
    ;;
  ci-fast|ci-full)
    export CI=1
    export USE_TEST_CACHE=1
    export CI_FULL=$([ "$cmd" = ci-full ] && echo 1 || echo 0)
    build_and_test
    ;;
  *)
    default_cmd_handler "$@"
    ;;
esac
