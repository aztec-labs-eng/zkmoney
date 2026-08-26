#!/usr/bin/env bash
# Contracts stage of the parallel all-layer deploy: allocate this run's manifest envelope, deploy
# the contract graph, and compose the contracts slice into the local profile document. Mirrors the
# contracts phase of `deployctl all deploy`; the composed profile rides a workflow artifact to the
# finalize job, which performs the deploy's single store write.
#
# Usage: contracts-stage.sh <target>

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

TARGET="${1:?target required}"
NETWORK="$(jq -r .network "targets/${TARGET}.json")"
COMMIT="$(git rev-parse HEAD)"

# A run-private envelope directory, so no earlier or concurrent run's envelope can be merged.
mkdir -p ".deploy-state/${NETWORK}"
run_dir="$(mktemp -d "${PWD}/.deploy-state/${NETWORK}/manifest.XXXXXX")"
trap 'rm -rf "${run_dir}"' EXIT
export MANIFEST_SLICE_PATH="${run_dir}/contracts.json"
export DEPLOY_SOURCE_COMMIT="${COMMIT}"
# Same run-private directory: the resolver writes its candidate here so both halves of the run read
# one file, and nothing survives the run to decide a later one.
export FACTORY_RESOLUTION_PATH="${run_dir}/factory-resolution.json"

deploy_args=(--target "${TARGET}")
[ "${NEW_FACTORY:-false}" != true ] || deploy_args+=(--new-factory)
scripts/deployctl contracts deploy "${deploy_args[@]}"
"${HERE}/publish-manifest.sh" contracts "${TARGET}" "${COMMIT}"
