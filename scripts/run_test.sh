#!/usr/bin/env bash
# Runs one test as CI3 runs it (scripts/test-cmds.sh lists them all), from the repository root:
#   scripts/run_test.sh <package> <test file> [vitest args]   a test file, under the package's vitest
#   scripts/run_test.sh <package> <package script> [args]      a package.json script, e.g. typecheck
#   scripts/run_test.sh graph-check     the dependency graph, and the tests of the .github scripts and iac functions
#   scripts/run_test.sh test-lint       that a change adds no skipped test, fixed sleep or filler transaction
#   scripts/run_test.sh tf-check        the Terraform format and validation check, with the pinned Terraform
#   scripts/run_test.sh stand-ins-only  that a test is refused anvil, a local network and docker, the Postgres suites
#                                       alone may run docker, and every package runner holds to it
# A package with needs of its own (a config per kind of file, a database) has its own scripts/run_test.sh, which this
# hands the test to. Every test runs under scripts/stand-ins-only.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
source scripts/stand-ins-only.sh
if [ -d "${1:-}" ] && [[ "$1" == */* ]]; then
  package=$1
  shift
  [ -x "$package/scripts/run_test.sh" ] && exec "$package/scripts/run_test.sh" "$@"
  cd "$package"
  case "$1" in
    *.test.* | *.spec.*) exec "$root/scripts/run_vitest.sh" "$@" ;;
    *) exec pnpm run "$@" ;;
  esac
fi
case "$1" in
  graph-check)
    pnpm graph:check
    exec node --test .github/scripts/check-manifest-factory.test.mjs \
      .github/scripts/publish-manifest.seed-envelope.test.mjs .github/scripts/dist-cache-keys.test.mjs \
      'iac/modules/app-tier/**/*.test.mjs' iac/accounts/prod/function/apex-links.test.mjs
    ;;
  test-lint)
    # CI3 clones the commit alone. A pull request fetches back to its merge base, and a push compares with its parent.
    base=origin/${PR_BASE_REF:-main}
    if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
      head=$(git rev-parse HEAD)
      if [ -z "${PR_BASE_REF:-}" ]; then
        git fetch -q --deepen=1 origin "$head"
        base=HEAD^
      else
        git fetch -q --depth=50 origin "+refs/heads/$PR_BASE_REF:refs/remotes/$base"
        for _ in $(seq 20); do
          git merge-base "$base" HEAD > /dev/null && break
          git fetch -q --deepen=50 origin "$PR_BASE_REF" "$head"
        done
      fi
    fi
    exec pnpm lint:tests --base "$base"
    ;;
  tf-check)
    # terraform init's working data in a directory of this run's own, not in each root under iac/.
    data=$(mktemp -d)
    trap 'rm -r "$data"' EXIT
    PATH=$PWD/.test-all/bin/terraform-1.10.5:$PATH TF_DATA_DIR=$data .github/scripts/tf-check.sh
    ;;
  stand-ins-only)
    for cmd in anvil aztec docker; do
      if out=$($cmd --version 2>&1); then echo "$cmd was not refused" >&2; exit 1; fi
      grep -q "stand-ins only: this test ran '$cmd --version'" <<< "$out" || { echo "$cmd: $out" >&2; exit 1; }
    done
    # The exception reaches the real docker (or, with none installed, at least not the refusal).
    out=$(TEST_REAL_POSTGRES=1 docker --version 2>&1 || true)
    if grep -q "stand-ins only" <<< "$out"; then echo "TEST_REAL_POSTGRES=1 was refused docker" >&2; exit 1; fi
    # A package's own runner can be run directly, so each takes the stubs too.
    for runner in $(git ls-files 'packages/*/scripts/run_test.sh' 'packages/*/*/scripts/run_test.sh'); do
      grep -qE '^source ".*/scripts/stand-ins-only\.sh"$' "$runner" ||
        { echo "$runner skips the stand-ins" >&2; exit 1; }
    done
    echo "stand-ins only: anvil, aztec and docker refused; the Postgres exception passes; every runner holds to it"
    ;;
  *)
    echo "unknown test: $*" >&2
    exit 1
    ;;
esac
