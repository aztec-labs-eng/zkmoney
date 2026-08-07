#!/usr/bin/env bash
# Resolve the `services` dispatch input into the image-build matrix. Empty input builds
# everything; an unknown name or a filter matching nothing fails, because an empty matrix
# is a silently successful no-op fan-out rather than an error.
#
# IMAGES and SERVICE_MAP are jq program text and `service=image` lines respectively, so
# both can carry #-commented entries for services deferred out of a tier.
#
# Usage: IMAGES=… SERVICE_MAP=… REQUESTED=<csv> resolve-image-matrix.sh

set -euo pipefail

: "${IMAGES:?IMAGES must be set}"
: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"
REQUESTED="${REQUESTED:-}"

ALL=$(jq -nc "${IMAGES}")

if [ -z "${REQUESTED// /}" ]; then
  echo "matrix=${ALL}" >> "${GITHUB_OUTPUT}"
  echo "::notice::Building all images"
  exit 0
fi

declare -A SERVICE_TO_IMAGE=()
while IFS= read -r line; do
  line="$(echo "${line%%#*}" | xargs)"
  [ -z "${line}" ] && continue
  SERVICE_TO_IMAGE["${line%%=*}"]="${line#*=}"
done <<< "${SERVICE_MAP:-}"

WANT=()
IFS=',' read -ra SVCS <<< "${REQUESTED}"
for raw in "${SVCS[@]}"; do
  s=$(echo "${raw}" | xargs)
  [ -z "${s}" ] && continue
  img="${SERVICE_TO_IMAGE[${s}]:-}"
  if [ -z "${img}" ]; then
    echo "::error::Unknown service '${s}'. Valid: ${!SERVICE_TO_IMAGE[*]}"
    exit 1
  fi
  WANT+=("${img}")
done

ASKED=$(printf '%s\n' "${WANT[@]}" | sort -u | jq -Rnc '[inputs]')
FILTERED=$(jq -c --argjson asked "${ASKED}" '[.[] | select(.image as $i | $asked | index($i))]' <<< "${ALL}")

if [ "$(jq 'length' <<< "${FILTERED}")" = "0" ]; then
  echo "::error::No image matches '${REQUESTED}'"
  exit 1
fi

echo "matrix=${FILTERED}" >> "${GITHUB_OUTPUT}"
echo "::notice::Building images: $(jq -r '[.[].image] | join(", ")' <<< "${FILTERED}")"
