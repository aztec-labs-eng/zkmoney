#!/usr/bin/env bash
# fmt + validate one terraform root. No credentials — `-backend=false` keeps it off S3.
#
# Usage: tf-check.sh <root>

set -euo pipefail

cd "${1:?root required}"
terraform fmt -check -diff .
terraform init -backend=false -input=false
terraform validate
