#!/usr/bin/env bash
# ci3 entry point. Builds the workspace packages and runs their canonical tests through ci3's
# make-driven build and parallel test engine. Package targets come from the pnpm graph
# (packages/tooling/ci-planner/ci3-makefile.mjs).
#
# Usage: ./bootstrap.sh <cmd>
#   prep           Submodules, install, contract artifacts, generated Makefile.
#   build          Build every workspace package.
#   test_cmds      Print the test commands of every package.
#   ci-fast        Build, then test the packages the diff against $CI3_BASE affects (all without a base).
#   ci-full        Build and test every package.
#   ci-docker CMD  Run `./bootstrap.sh CMD` in the CI image, on a fresh clone of HEAD.
#   ci-ec2 MODE    On a ci3 build instance (./ci.sh): fetch Oxide, then ci-docker ci-MODE.
#
# Env:
#   CI3_BUILD_CACHE=1     Restore and save package outputs through ci3's cache (S3, or CACHE_LOCAL_DIR).
#   CI3_BASE=<ref>        Base ref for ci-fast selection.
#   CI3_SANDBOX=1         Also run the SDK sandbox shards, each in its own sandbox group
#                         (ci3-local/sandbox_group), when the plan selects them.
#   CI3_RUN_TIMEOUT=45m   Hard limit on one ci-* run.
#   BUILD_TIMEOUT=900s    Hard limit on one package build. Tests take TIMEOUT from graph.json.
if [ ! -f "$(git rev-parse --show-toplevel)/ci3/source" ]; then
  echo "ci3 submodule is not initialised. Run: git submodule update --init ci3" >&2
  exit 1
fi
source $(git rev-parse --show-toplevel)/ci3/source_bootstrap

export DENOISE=${DENOISE:-1}
# Without Redis ci3 keeps no test logs, so print a failing test's log.
[ "$CI_REDIS_AVAILABLE" -eq 0 ] && export DUMP_FAIL=${DUMP_FAIL:-1}
export MAKEFLAGS="-j${MAKE_JOBS:-$(get_num_cpus)}"
export test_cmds_file=/tmp/test_cmds
gen_dir=$root/.ci3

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

function check_toolchains {
  local util
  for util in jq yq parallel git zstd node pnpm forge; do
    if ! command -v $util &>/dev/null; then
      echo_stderr "$util not found. Run in the CI image: ./bootstrap.sh ci-docker <cmd>"
      exit 1
    fi
  done
}

# Contract artifacts and Oxide's forge output, kept by scripts/bootstrap-worktree.sh in a cache
# directory that ci3's build cache carries between runs.
function contract_artifacts {
  export OBSIDION_BUILD_CACHE=$HOME/.cache/obsidion-wallet-ci3
  local hash artifact restored=0
  hash=$(cache_content_hash \
    '^packages/contracts/(contracts|circuits)/' '^packages/contracts/scripts/' '^vendor/oxide$' \
    '^\.github/scripts/noir-cache\.mjs$' '^scripts/bootstrap-worktree\.sh$' '^package\.json$')
  artifact=obsidion-contract-artifacts-$hash.tar.zst
  if [ "${CI3_BUILD_CACHE:-0}" -eq 1 ] && cache_download $artifact $OBSIDION_BUILD_CACHE; then
    restored=1
  fi
  timeout -v ${BUILD_TIMEOUT:-900s} scripts/bootstrap-worktree.sh none
  if [ "${CI3_BUILD_CACHE:-0}" -eq 1 ] && [ "$restored" -eq 0 ]; then
    (cd $OBSIDION_BUILD_CACHE && cache_upload $artifact .)
  fi
}
export -f contract_artifacts

# Writes the Makefile and graph.json. With a base, the fast goal tests only what the planner selects.
function generate {
  local plan_args=(--all)
  # A base the clone cannot reach fails open to every package, as the GitHub planner does.
  if [ -n "${CI3_BASE:-}" ] && git merge-base "$CI3_BASE" HEAD &>/dev/null; then
    plan_args=(--base "$CI3_BASE")
  elif [ -n "${CI3_BASE:-}" ]; then
    echo_stderr "No merge base with $CI3_BASE: testing every package."
  fi
  mkdir -p $gen_dir
  node packages/tooling/ci-planner/ci-plan.mjs "${plan_args[@]}" --json >$gen_dir/plan.json
  node packages/tooling/ci-planner/ci3-makefile.mjs --out-dir $gen_dir --plan $gen_dir/plan.json
}

function prep {
  check_toolchains
  echo_header "prep"
  git submodule update --init vendor/oxide
  denoise contract_artifacts
  generate
}

function build {
  prep
  echo_header "build"
  make -f $gen_dir/Makefile build
}

function test_cmds {
  check_toolchains
  generate >/dev/null
  local out
  out=$(mktemp)
  make -s -f $gen_dir/Makefile full TEST_CMDS=$out >/dev/null
  grep -v '^$' $out
  rm -f $out
}

# Runs the test engine beside make: each package's tests start once its build closure is built.
function build_and_test {
  prep
  echo_header "build and test"
  rm -f $test_cmds_file
  touch $test_cmds_file
  setsid color_prefix "test-engine" "denoise \"test_engine $test_cmds_file\"" &
  test_engine_pid=$!

  make -f $gen_dir/Makefile $1 &
  make_pid=$!

  while [ -n "$make_pid" ] || [ -n "$test_engine_pid" ]; do
    wait -p finished -n $make_pid $test_engine_pid &>/dev/null
    if [ "$finished" == "$make_pid" ]; then
      make_pid=
      if [ "${CI3_SANDBOX:-0}" -eq 1 ] && jq -e .capabilities.sandboxSdk $gen_dir/plan.json >/dev/null; then
        ci3-local/sandbox_test_cmds | filter_test_cmds | atomic_append $test_cmds_file
      fi
      echo STOP >>$test_cmds_file
    fi
    if [ "$finished" == "$test_engine_pid" ]; then
      test_engine_pid=
    fi
  done
}

# A fresh clone in a container stands in for the EC2 build instance on a developer machine.
function ci_docker {
  local image=obsidion-ci3:$(cache_content_hash '^ci3-local/Dockerfile$')
  docker_has_image $image || docker build -t $image ci3-local
  # The container clones the submodules from this checkout.
  git submodule update --init vendor/oxide
  local name=obsidion-ci3-$(git rev-parse --short HEAD)-$$
  local git_dir
  git_dir=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
  # The checkout and its git directory keep their host paths, so worktree and submodule links resolve.
  # Sandbox groups are siblings started on this machine's daemon, so the clone must sit on a host
  # path too: a work directory mounted at the same path.
  local work= repo=/home/node/repo sandbox_args=()
  if [ "${CI3_SANDBOX:-0}" -eq 1 ]; then
    work=${CI3_WORKDIR:-$HOME/.cache/obsidion-ci3/work}/$name
    repo=$work/repo
    mkdir -p $work
    sandbox_args=(-v $work:$work -v /var/run/docker.sock:/var/run/docker.sock
      --group-add $(stat -c %g /var/run/docker.sock) -e CI3_SANDBOX)
  fi
  local code=0
  docker run --rm --name $name \
    -v $root:$root:ro -v $git_dir:$git_dir:ro \
    --tmpfs /tmp:exec,size=8g \
    -e CI=1 -e CI3_BUILD_CACHE -e CI3_BASE -e CI3_RUN_TIMEOUT -e CACHE_LOCAL_DIR -e NO_CACHE \
    -e CI_SSM_MODE=1 -e NO_FAIL_FAST -e MAKE_JOBS -e BUILD_TIMEOUT -e DENOISE \
    ${CACHE_LOCAL_DIR:+-v $CACHE_LOCAL_DIR:$CACHE_LOCAL_DIR} \
    "${sandbox_args[@]}" \
    ${CI3_DOCKER_ARGS:-} \
    $image bash -c "
      set -euo pipefail
      git clone -q $root $repo && cd $repo
      git config submodule.vendor/oxide.url $root/vendor/oxide
      git config submodule.ci3.url $root/ci3
      git -c protocol.file.allow=always submodule update -q --init vendor/oxide ci3
      ./bootstrap.sh $*" || code=$?
  [ -z "$work" ] || rm -rf $work
  return $code
}

case "$cmd" in
  prep | build | test_cmds)
    $cmd
    ;;
  ci-fast)
    export CI=1
    export USE_TEST_CACHE=1
    exec timeout -v --kill-after=60s ${CI3_RUN_TIMEOUT:-45m} $0 _build_and_test fast
    ;;
  ci-full)
    export CI=1
    export USE_TEST_CACHE=1
    exec timeout -v --kill-after=60s ${CI3_RUN_TIMEOUT:-45m} $0 _build_and_test full
    ;;
  _build_and_test)
    build_and_test "$@"
    ;;
  ci-docker)
    ci_docker "$@"
    ;;
  ci-ec2)
    # bootstrap_ec2 clones this repository and ci3 only. Oxide is private and needs its own token.
    if [ -z "${OXIDE_SUBMODULE_PAT:-}" ]; then
      echo_stderr "OXIDE_SUBMODULE_PAT is not set on the build instance: cannot fetch vendor/oxide."
      exit 1
    fi
    OXIDE_PAT=$OXIDE_SUBMODULE_PAT GITHUB_ENV=/dev/null .github/scripts/init-oxide-submodule.sh
    if [ -n "${PR_BASE_REF:-}" ]; then
      # The instance clones one commit. Enough history usually holds the merge base; without it,
      # generate falls back to every package.
      git fetch -q --depth 200 origin "+refs/heads/$PR_BASE_REF:refs/remotes/origin/$PR_BASE_REF" || true
      git fetch -q --deepen 200 origin || true
      # A commit, not a ref: the Docker clone copies the objects but not remote-tracking refs.
      export CI3_BASE=${CI3_BASE:-$(git rev-parse -q --verify "origin/$PR_BASE_REF" || true)}
    fi
    export CI3_BUILD_CACHE=${CI3_BUILD_CACHE:-1}
    ci_docker ci-${1:?usage: bootstrap.sh ci-ec2 fast|full}
    ;;
  *)
    default_cmd_handler "$@"
    ;;
esac
