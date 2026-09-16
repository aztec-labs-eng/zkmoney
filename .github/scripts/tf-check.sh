#!/usr/bin/env bash
# fmt the whole iac tree, then init + validate every root. `-recursive` is load-bearing:
# `fmt -check .` inside a root does not descend into ../../modules, so without it the shared
# modules are format-checked by nothing. Validate needs no such sweep — a root's validate reports
# errors inside the modules it references.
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

terraform -chdir=iac/launch-campaign test
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s .github/scripts -p "campaign_facts*test.py"
