#!/usr/bin/env bash
set -euo pipefail

[[ $# -eq 2 ]] || { echo 'usage: plan_playground_root OUTPUT_DIR RELEASES_BUCKET' >&2; exit 2; }
: "${TARGET_ENVIRONMENT:?TARGET_ENVIRONMENT is required}"
source "${BASH_SOURCE[0]%/*}/unset_signing_keys.sh"
directory=$(realpath -m "$1")
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
node dist/cli.js prepare_playground_root "$directory" "$2"
exec bash bash/etherplan/run_deployment_root.sh plan "$TARGET_ENVIRONMENT" "$directory/inputs.json"
