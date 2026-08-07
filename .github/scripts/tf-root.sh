#!/usr/bin/env bash
# Map a job id to its terraform root: check-staging-app -> iac/envs/staging/app. Jobs pass
# ${{ github.job }} rather than a literal path, so a job cannot act on the wrong root.
#
# Usage: root=$(tf-root.sh check-staging-app)

set -euo pipefail

id="${1:?job id required}"
rest="${id#*-}"                      # strip check- / plan- / apply-
root="iac/envs/${rest//-//}"

[ -d "${root}" ] || { echo "No such root: ${root} (from job '${id}')" >&2; exit 1; }
echo "${root}"
