#!/usr/bin/env bash
# Re-plan the root this job is named for and apply that exact plan atomically — any PR comment
# was only ever an advisory preview against the pre-merge tree. PLAN_ONLY=true stops before
# the apply.
#
# Usage: [PLAN_ONLY=true] tf-apply.sh <job-id>

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../.." && pwd)"
ROOT="$("${HERE}/tf-root.sh" "${1:?job id required}")"
ENV="$("${HERE}/tf-root.sh" -e "$1")"
cd "${ROOT}"

init_args=(-input=false)
plan_args=(-input=false -lock-timeout=120s)
if [ -n "${ENV}" ]; then
  # The joint root's backend is partial; each tier keeps its pre-consolidation state path.
  init_args+=(
    -backend-config="bucket=obsidion-tfstate-${ENV}"
    -backend-config="key=iac/envs/${ENV}/app/terraform.tfstate"
  )
  plan_args+=(-var "environment=${ENV}")
fi

terraform init "${init_args[@]}"
terraform plan "${plan_args[@]}" -out=tfplan

if [ "${PLAN_ONLY:-}" = true ]; then
  echo "### 📋 \`${ROOT}\`${ENV:+ (${ENV})} planned only (plan_only=true)" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"
  exit 0
fi

terraform apply -input=false -lock-timeout=120s tfplan
echo "### ✅ \`${ROOT}\`${ENV:+ (${ENV})} applied" >> "${GITHUB_STEP_SUMMARY:-/dev/stdout}"

# Account roots create permissions but publish no client facts. A successful joint app-root apply
# records the service URLs it just published into this checkout's release; plan-only runs return
# above. The whole services/ subtree is read in one call — the CLI paginates and a tier that does
# not run a service simply has no parameter for it.
if [ "${ROOT}" = "iac/deployment" ] && [ -n "${ENV}" ]; then
  source_commit="$(git -C "${REPO_ROOT}" rev-parse HEAD)"
  table="$("${HERE}/read-ssm-facts.sh" "${ENV}" deployments/table-name)"
  env_file="${REPO_ROOT}/iac/deployment/envs/${ENV}.json"
  services_path="$(jq -r .ssmPrefix "${env_file}")/facts/services/"

  facts=()
  while read -r name value; do
    [ -n "${name}" ] || continue
    facts+=(--fact "services/${name#"${services_path}"}=${value}")
  done < <(
    aws ssm get-parameters-by-path \
      --region "$(jq -r .awsRegion "${env_file}")" \
      --path "${services_path}" --recursive \
      --query "Parameters[].[Name,Value]" --output text
  )

  # bash 3.2 treats "${facts[@]}" on an empty array as unbound under set -u, and a tier with no
  # published service URLs is a broken apply rather than a no-op.
  [ ${#facts[@]} -gt 0 ] || { echo "no service facts published under ${services_path}" >&2; exit 1; }

  # Declaring precedes recording: a release holding infra facts whose plan does not include infra is
  # one `assertReleaseComplete` refuses outright, so recording without declaring would produce a
  # release that can never be reconciled.
  "${HERE}/declare-plan.sh" "${ENV}" "${source_commit}" --components infra

  pnpm --dir "${REPO_ROOT}/packages/backend/config-service" release -- \
    record-infra --env "${ENV}" --table "${table}" --source-commit "${source_commit}" "${facts[@]}"
fi
