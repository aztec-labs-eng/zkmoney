#!/usr/bin/env bash
# Proves the class release base pins a present, byte-matching manifest whose blobs are all present,
# before any tier mutation. The publish repeats the blob check, but by then infra and contracts have
# already moved.
#
# Usage: check_class_release_base.sh <target>

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/../lib/class_release_common.sh"
load_class_release "${1:?target required}"
SHA="${GITHUB_SHA:-$(git rev-parse HEAD)}"

previous_profile="$(mktemp)"
previous_manifest="$(mktemp)"
trap 'rm -f "${previous_profile}" "${previous_manifest}"' EXIT
fetch_base "${previous_profile}" "${previous_manifest}"
[ "${HAS_BASE}" = true ] || exit 0

err="$(mktemp)"
count=0
while read -r sha; do
  key="artifacts/${GENERATION}/${sha}.json"
  aws s3api head-object --bucket "${CS_BUCKET}" --key "${key}" >/dev/null 2>"${err}" || {
    echo "class release base: s3://${CS_BUCKET}/${key} is missing or unreadable: $(cat "${err}")" >&2
    rm -f "${err}"
    exit 1
  }
  count=$((count + 1))
done < <(jq -r '.classes[].artifact.sha256' "${previous_manifest}" | sort -u)
rm -f "${err}"
echo "class release base: ${count} carried blobs present"
