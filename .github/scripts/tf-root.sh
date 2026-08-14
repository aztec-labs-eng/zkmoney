#!/usr/bin/env bash
# Map a job id to its terraform root, or with -e / -k to the environment flag and the injected
# backend state key that root takes:
# apply-accounts-prod -> iac/accounts/prod (env ""), check-staging-app / apply-prod-app ->
# iac/deployment (env staging / prod), plan-staging-desktop -> iac/desktop-deployment as staging —
# the flagged roots are one root per concern, two tiers each, never split per tier.
# Jobs pass ${{ github.job }} rather than a literal path, so a job cannot act on the
# wrong root.
#
# Usage: root=$(tf-root.sh apply-accounts-prod)
#        env=$(tf-root.sh -e apply-staging-app)
#        key=$(tf-root.sh -k apply-staging-desktop)

set -euo pipefail

mode=root
case "${1:-}" in
  -e) mode=env; shift ;;
  -k) mode=key; shift ;;
esac
id="${1:?job id required}"
rest="${id#*-}"                      # strip check- / plan- / apply-

# state: the path segment under iac/envs/<env>/ this root's state lives at. "app" is the joint
# backend root's pre-consolidation path, kept so the key doesn't move.
case "${rest}" in
  staging-app)     root="iac/deployment" env="staging" state="app" ;;
  prod-app)        root="iac/deployment" env="prod" state="app" ;;
  staging-desktop) root="iac/desktop-deployment" env="staging" state="desktop" ;;
  prod-desktop)    root="iac/desktop-deployment" env="prod" state="desktop" ;;
  *)               root="iac/${rest//-//}" env="" state="" ;;
esac

[ -d "${root}" ] || { echo "No such root for job '${id}'" >&2; exit 1; }

case "${mode}" in
  env) echo "${env}" ;;
  key) if [ -n "${env}" ]; then echo "iac/envs/${env}/${state}/terraform.tfstate"; else echo ""; fi ;;
  *)   echo "${root}" ;;
esac
