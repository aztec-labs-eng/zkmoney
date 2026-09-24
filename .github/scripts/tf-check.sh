#!/usr/bin/env bash
# fmt the whole iac tree, then init + validate every root. `-recursive` is load-bearing:
# `fmt -check .` inside a root does not descend into ../../modules, so without it the shared
# modules are format-checked by nothing. Validate needs no such sweep — a root's validate reports
# errors inside the modules it references.
#
# Then `terraform test` runs in every iac/ directory that has a tests/ directory with *.tftest.hcl
# files. Found by that convention, so adding a suite needs no change here. Suites must mock every
# provider: this script has no credentials.
#
# The account roots are here even though CI never applies them: this is credential-free, so it is
# the one place they can be checked, and it reaches the required gate through ci.yml.
#
# No credentials: `-backend=false` keeps init off S3 and validate reads nothing remote.
#
# Usage: tf-check.sh          (from the repo root)

set -euo pipefail

# launch-campaign validates Lambda artifact hashes; this checks configuration shape without
# building application code.
# shellcheck source=.github/scripts/campaign-lambda-placeholders.sh
source "$(dirname "${BASH_SOURCE[0]}")/campaign-lambda-placeholders.sh"
campaign_lambda_placeholders

terraform fmt -check -diff -recursive iac/

for root in iac/zkmoney-app iac/accounts/dev iac/accounts/staging iac/accounts/prod iac/launch-campaign; do
  (cd "${root}" && terraform init -backend=false -input=false && terraform validate)
done

# .terraform* holds downloaded modules, which can ship their own tests. Assigned first so a find failure
# stops the script instead of running no suites.
tests_dirs="$(find iac -name '.terraform*' -prune -o -type d -name tests -print | sort)"
while IFS= read -r tests_dir; do
  [[ -n "${tests_dir}" ]] && compgen -G "${tests_dir}/*.tftest.hcl" >/dev/null || continue
  (cd "$(dirname "${tests_dir}")" && terraform init -backend=false -input=false && terraform test)
done <<<"${tests_dirs}"
