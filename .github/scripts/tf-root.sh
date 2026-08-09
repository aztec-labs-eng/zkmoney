#!/usr/bin/env bash
# Map a job id to its terraform root: apply-accounts-prod -> iac/accounts/prod,
# check-staging-app -> iac/envs/staging/app (env roots keep the implicit envs/ prefix
# until they collapse into one flagged root). Jobs pass ${{ github.job }} rather than a
# literal path, so a job cannot act on the wrong root.
#
# Usage: root=$(tf-root.sh apply-accounts-prod)

set -euo pipefail

id="${1:?job id required}"
rest="${id#*-}"                      # strip check- / plan- / apply-
root="iac/${rest//-//}"
[ -d "${root}" ] || root="iac/envs/${rest//-//}"

[ -d "${root}" ] || { echo "No such root for job '${id}'" >&2; exit 1; }
echo "${root}"
