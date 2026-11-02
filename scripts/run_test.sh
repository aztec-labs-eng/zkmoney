#!/usr/bin/env bash
# One of the repository's own checks, as CI3 runs it (scripts/test-cmds.sh lists them):
#   scripts/run_test.sh graph-check   the dependency graph, and the tests of the .github scripts and iac functions
#   scripts/run_test.sh tf-check      the Terraform format and validation check, with the pinned Terraform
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
  *)
    echo "unknown check: $1" >&2
    exit 1
    ;;
esac
