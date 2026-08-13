#!/usr/bin/env bash
# Declare this commit's release plan for one component, before that component does any work.
#
# Nothing downstream can proceed without a plan — `check-backend` refuses a roll and
# `contract-selection` refuses a deploy — so a component that never declared one fails late, after
# secrets are loaded and images are built. Each component workflow declares its own slice here
# instead, at the front of the run, and the slices union into the release plan.
#
# `--correct-plan` is what makes the union safe: it may add but never remove, and the store
# compare-and-sets on the plan it observed, so two components declaring concurrently cannot lose each
# other's additions. The contract names are checked against PROFILE_CONTRACTS by the CLI, so a typo
# is rejected rather than quietly widening the plan.
#
# Usage: declare-plan.sh <env> <full-source-commit> --components <csv> [--services <csv>]
#                        [--contracts <csv>]
#
#   declare-plan.sh staging "${GITHUB_SHA}" --components backend --services account-service,zkmoney-api
#   declare-plan.sh staging "${GITHUB_SHA}" --components contracts            # all deployable contracts
#   declare-plan.sh staging "${GITHUB_SHA}" --components infra

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

ENV_NAME="${1:?environment required}"
shift
SOURCE_COMMIT="${1:?full source commit required}"
shift

components="" services="" contracts=""
while [ $# -gt 0 ]; do
  case "$1" in
    --components) components="${2:?--components needs a value}"; shift 2 ;;
    --services) services="${2:?--services needs a value}"; shift 2 ;;
    --contracts) contracts="${2:?--contracts needs a value}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done
[ -n "${components}" ] || { echo "--components is required" >&2; exit 1; }

TABLE="$("${HERE}/read-ssm-facts.sh" "${ENV_NAME}" deployments/table-name)"

args=(plan --env "${ENV_NAME}" --table "${TABLE}" --source-commit "${SOURCE_COMMIT}"
  --components "${components}" --correct-plan)
[ -z "${services}" ] || args+=(--services "${services}")
[ -z "${contracts}" ] || args+=(--contracts "${contracts}")

pnpm --dir packages/backend/config-service release -- "${args[@]}"
