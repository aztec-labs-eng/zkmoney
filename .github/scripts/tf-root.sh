#!/usr/bin/env bash
# Map a job id to its terraform root, or with -e to the environment flag that root takes:
# apply-accounts-prod -> iac/accounts/prod (env ""), check-staging-app / apply-prod-app ->
# iac/deployment (env staging / prod — the joint root is flagged, not split per tier).
# Jobs pass ${{ github.job }} rather than a literal path, so a job cannot act on the
# wrong root.
#
# Usage: root=$(tf-root.sh apply-accounts-prod)
#        env=$(tf-root.sh -e apply-staging-app)

set -euo pipefail

mode=root
if [ "${1:-}" = "-e" ]; then mode=env; shift; fi
id="${1:?job id required}"
rest="${id#*-}"                      # strip check- / plan- / apply-

case "${rest}" in
  staging-app) root="iac/deployment" env="staging" ;;
  prod-app)    root="iac/deployment" env="prod" ;;
  *)           root="iac/${rest//-//}" env="" ;;
esac

[ -d "${root}" ] || { echo "No such root for job '${id}'" >&2; exit 1; }

if [ "${mode}" = env ]; then echo "${env}"; else echo "${root}"; fi
