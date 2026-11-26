#!/usr/bin/env bash
# Builds one Oxide periphery service image for linux/amd64 and pushes it to the environment's repository under the tag
# git-<commit>, unless that tag is there already. Releases name the digest this prints, never the tag.
# usage: build_service_image.sh SERVICE REPOSITORY_URL OUTPUT_JSON
set -euo pipefail

[[ $# -eq 3 ]] || { echo 'usage: build_service_image SERVICE REPOSITORY_URL OUTPUT_JSON' >&2; exit 2; }
service=$1
repository=$2
output=$3
repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd -P)
# shellcheck source=bash/lib/service_images.sh
source "$(dirname "${BASH_SOURCE[0]}")/../lib/service_images.sh"
recipe=$(service_build_args "$service")
mapfile -t build_args <<<"$recipe"
[[ $repository =~ ^[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/zkmoney-$service-[a-z0-9-]+$ ]] || {
  echo "Invalid repository for $service: $repository" >&2
  exit 2
}
commit=$(git -C "$repo_root" rev-parse HEAD)
tag="git-$commit"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if digest=$(aws ecr describe-images --repository-name "${repository#*/}" --image-ids "imageTag=$tag" \
  --query 'imageDetails[0].imageDigest' --output text 2>"$work/ecr-error"); then
  echo "Image tag $tag exists; using it." >&2
else
  grep -q '(ImageNotFoundException)' "$work/ecr-error" || { cat "$work/ecr-error" >&2; exit 1; }
  aws ecr get-login-password | docker login --username AWS --password-stdin "${repository%%/*}" >&2
  (cd "$repo_root" && docker buildx build --platform linux/amd64 --provenance=false --sbom=false --push \
    "${build_args[@]}" --metadata-file "$work/metadata.json" --tag "$repository:$tag" .) >&2
  digest=$(jq -er '."containerimage.digest"' "$work/metadata.json")
fi
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Invalid image digest: $digest" >&2; exit 1; }
mkdir -p "$(dirname "$output")"
jq -n --arg service "$service" --arg image "$repository@$digest" --arg digest "$digest" --arg tag "$tag" \
  --arg sourceCommit "$commit" '{service: $service, image: $image, digest: $digest, tag: $tag, sourceCommit: $sourceCommit}' \
  > "$output"
