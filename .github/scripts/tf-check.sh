#!/usr/bin/env bash
# fmt + validate the one root CI owns. `-recursive` is load-bearing: `fmt -check .` inside the
# root does not descend into ../modules, so without it the shared modules are format-checked by
# nothing. Validate needs no such sweep — the root's validate reports errors inside the modules it
# references.
#
# iac/accounts is not here: it is applied from a workstation, and ci-accounts-guard.yml covers it.
#
# No credentials: `-backend=false` keeps init off S3 and validate reads nothing remote.
#
# Usage: tf-check.sh          (from the repo root)

set -euo pipefail

terraform fmt -check -diff -recursive iac/deployment iac/modules
cd iac/deployment
terraform init -backend=false -input=false
terraform validate
