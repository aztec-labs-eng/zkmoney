#!/usr/bin/env bash
# fmt the whole iac tree, then init + validate every root against its committed provider lock.
# `-recursive` is load-bearing:
# `fmt -check .` inside a root does not descend into ../../modules, so without it the shared
# modules are format-checked by nothing. Validate needs no such sweep — a root's validate reports
# errors inside the modules it references.
#
# The account roots are here even though CI never applies them: this is credential-free, so it is
# the one place they can be checked, and it reaches the required gate through ci.yml.
#
# Except accounts/prod, for now: its sentinel.tf pulls a git module from the private
# chainalert-sentinel repo, which this job has no credential to clone, so its init would fail the
# gate for every iac/ PR. It is still format-checked below; its validate and lock check run only
# where an operator inits it. Restore it once the job can read that module.
#
# No credentials: `-backend=false` keeps init off S3 and validate reads nothing remote.
#
# Usage: tf-check.sh          (from the repo root)

set -euo pipefail

# Pins every init below to the committed .terraform.lock.hcl, including any added later.
export TF_CLI_ARGS_init=-lockfile=readonly

# launch-campaign validates Lambda artifact hashes; this checks configuration shape without
# building application code.
# shellcheck source=.github/scripts/campaign-lambda-placeholders.sh
source "$(dirname "${BASH_SOURCE[0]}")/campaign-lambda-placeholders.sh"
campaign_lambda_placeholders

terraform fmt -check -diff -recursive iac/

for root in iac/zkmoney-app iac/accounts/dev iac/accounts/staging iac/launch-campaign; do
  (cd "${root}" && terraform init -backend=false -input=false && terraform validate)
done
