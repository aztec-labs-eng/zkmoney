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
source "${HERE}/target-env.sh" "${TARGET}"
NETWORK="$(jq -r .network "${TARGET_FILE}")"
COMMIT="$(git rev-parse HEAD)"

# A run-private envelope directory, so no earlier or concurrent run's envelope can be merged.
mkdir -p ".deploy-state/${NETWORK}"
run_dir="$(mktemp -d "${PWD}/.deploy-state/${NETWORK}/manifest.XXXXXX")"
trap 'rm -rf "${run_dir}"' EXIT
export MANIFEST_SLICE_PATH="${run_dir}/contracts.json"
export DEPLOY_SOURCE_COMMIT="${COMMIT}"

"${HERE}/publish-manifest.sh" seed-envelope "${TARGET}"
packages/tooling/deployctl/bin/deployctl contracts deploy --target "${TARGET}"
"${HERE}/publish-manifest.sh" contracts "${TARGET}" "${COMMIT}"
