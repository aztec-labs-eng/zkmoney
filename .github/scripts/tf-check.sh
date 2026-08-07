#!/usr/bin/env bash
# fmt + validate the root this job is named for. No credentials — `-backend=false` keeps it
# off S3.
#
# Usage: tf-check.sh <job-id>

set -euo pipefail

cd "$("$(dirname "$0")/tf-root.sh" "${1:?job id required}")"
terraform fmt -check -diff .
terraform init -backend=false -input=false
terraform validate
