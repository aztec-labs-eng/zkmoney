#!/usr/bin/env bash
# fmt + validate the two account roots and warn that CI will not apply them. No credentials:
# `-backend=false` keeps init off S3 and validate reads nothing remote.
#
# Usage: tf-accounts-check.sh          (from the repo root)

set -euo pipefail

terraform fmt -check -diff -recursive iac/accounts

for root in iac/accounts/nonprod iac/accounts/prod; do
  (cd "${root}" && terraform init -backend=false -input=false && terraform validate)
done

echo "::warning title=iac/accounts changed::CI does not apply the account roots. Apply them from a workstation — before merging, if this widens a CI role's policy."
