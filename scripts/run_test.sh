#!/usr/bin/env bash
# Runs one test as CI3 runs it (scripts/test-cmds.sh lists them all), from the repository root:
#   scripts/run_test.sh <package> <test file> [vitest args]   a test file, under the package's vitest
#   scripts/run_test.sh <package> <package script> [args]      a package.json script, e.g. typecheck
#   scripts/run_test.sh graph-check     the dependency graph, and the tests of the .github scripts and iac functions
#   scripts/run_test.sh tf-check        the Terraform format and validation check, with the pinned Terraform
#   scripts/run_test.sh stand-ins-only  that a test is refused anvil, a local network and docker, the Postgres suites
#                                       alone may run docker, and every package runner holds to it
#   scripts/run_test.sh flake-log       the tests of the scripts that file flakes and failures on main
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
  flake-log)
    exec python3 -I -B -m unittest discover -s scripts -p '*_test.py'
    ;;
  *)
    echo "unknown test: $*" >&2
    exit 1
    ;;
esac
