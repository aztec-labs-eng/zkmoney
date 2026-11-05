#!/usr/bin/env bash
# One of the repository's own checks, as CI3 runs it (scripts/test-cmds.sh lists them):
#   scripts/run_test.sh graph-check   the dependency graph, and the tests of the .github scripts and iac functions
#   scripts/run_test.sh tf-check      the Terraform format and validation check, with the pinned Terraform
#   scripts/run_test.sh stand-ins-only  that a test command is refused anvil, a local network and docker, and that the
#                                       Postgres suites' exception lets them run docker alone
set -euo pipefail
cd "$(dirname "$0")/.."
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
    guard=scripts/stand-ins-only.sh
    for cmd in anvil aztec docker; do
      if out=$($guard $cmd --version 2>&1); then echo "$cmd was not refused" >&2; exit 1; fi
      grep -q "stand-ins only: this test ran '$cmd --version'" <<< "$out" || { echo "$cmd: $out" >&2; exit 1; }
    done
    # The exception reaches the real docker (or, with none installed, at least not the refusal).
    out=$(TEST_REAL_POSTGRES=1 $guard docker --version 2>&1 || true)
    if grep -q "stand-ins only" <<< "$out"; then echo "TEST_REAL_POSTGRES=1 was refused docker" >&2; exit 1; fi
    echo "stand-ins only: anvil, aztec and docker refused; the Postgres exception passes"
    ;;
  *)
    echo "unknown check: $1" >&2
    exit 1
    ;;
esac
