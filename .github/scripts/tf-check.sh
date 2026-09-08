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

# launch-campaign validates Lambda artifact hashes. CI checks configuration shape without building
# application code, so create only missing placeholders and remove exactly those on exit.
campaign_dist="packages/launch-campaign-web/dist-lambda"
mkdir -p "${campaign_dist}"
generated_artifacts=()
for artifact in "${campaign_dist}/api-lambda.zip" "${campaign_dist}/push-lambda.zip"; do
  if [[ ! -f "${artifact}" ]]; then
    touch "${artifact}"
    generated_artifacts+=("${artifact}")
  fi
done
cleanup() {
  for artifact in "${generated_artifacts[@]}"; do
    rm -f -- "${artifact}"
  done
}
trap cleanup EXIT

terraform fmt -check -diff -recursive iac/

for root in iac/deployment iac/accounts/dev iac/accounts/staging iac/accounts/prod iac/launch-campaign; do
  (cd "${root}" && terraform init -backend=false -input=false && terraform validate)
done

# Exercise module input combinations with AWS mocked; no credentials or live resources.
(cd iac/modules/lib/waf-managed && terraform init -backend=false -input=false && terraform test)
