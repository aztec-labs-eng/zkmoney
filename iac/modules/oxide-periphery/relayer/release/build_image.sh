#!/usr/bin/env bash
# Builds aztec-relay's relayer image from the pinned vendor/aztec-relay, with its own release-image/Dockerfile.
#   build_image.sh push REPOSITORY_URL OUTPUT_JSON  pushes it under the tag git-<commit>, unless that tag is there
#                                                   already, and writes the digest that a release names
#   build_image.sh load TAG                         loads it into the local Docker
# It needs the relayer's packages built: pnpm --filter @obsidion/aztec-relay-build build:relayer.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
repo=$(cd "$here/../../../../.." && pwd -P)
relay="$repo/vendor/aztec-relay"
die() { echo "ERROR: $*" >&2; exit 1; }

mode=${1:-}
case "$mode:$#" in
  push:3 | load:2) ;;
  *) die 'usage: build_image.sh push REPOSITORY_URL OUTPUT_JSON | load TAG' ;;
esac

# pin CHECKOUT PATH: the commit CHECKOUT's HEAD pins the submodule at PATH to.
pin() { git -C "$1" ls-tree HEAD "$2" | awk '{ print $3 }'; }
# The tag names this checkout's commit, so the image is built from exactly its pins.
for module in vendor/aztec-relay vendor/oxide; do
  [[ $(git -C "$repo/$module" rev-parse HEAD) == "$(pin "$repo" "$module")" ]] \
    || die "$module is not at the commit this checkout pins."
done
# aztec-relay's packages are built against vendor/oxide in place of its own Oxide submodule.
[[ $(pin "$relay" yarn-project/vendor/oxide) == "$(pin "$repo" vendor/oxide)" ]] \
  || die 'vendor/aztec-relay pins another Oxide commit than vendor/oxide.'

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
node "$here/image_context.mjs" "$relay/release-image/Dockerfile.dockerignore" "$relay" "$repo/vendor/oxide" \
  "$work/context"
build=(docker buildx build --platform linux/amd64 --provenance=false --sbom=false
  --file "$relay/release-image/Dockerfile")

if [[ $mode == load ]]; then
  "${build[@]}" --load --tag "$2" "$work/context" >&2
  exit 0
fi

repository=$2
output=$3
[[ $repository =~ ^[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/zkmoney-aztec-relayer-[a-z0-9-]+$ ]] \
  || die "Invalid relayer repository: $repository"
commit=$(git -C "$repo" rev-parse HEAD)
tag="git-$commit"
if digest=$(aws ecr describe-images --repository-name "${repository#*/}" --image-ids "imageTag=$tag" \
  --query 'imageDetails[0].imageDigest' --output text 2>"$work/ecr-error"); then
  echo "Image tag $tag exists; using it." >&2
else
  grep -q '(ImageNotFoundException)' "$work/ecr-error" || { cat "$work/ecr-error" >&2; exit 1; }
  aws ecr get-login-password | docker login --username AWS --password-stdin "${repository%%/*}" >&2
  "${build[@]}" --push --metadata-file "$work/metadata.json" --tag "$repository:$tag" "$work/context" >&2
  digest=$(jq -er '."containerimage.digest"' "$work/metadata.json")
fi
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || die "Invalid image digest: $digest"
mkdir -p "$(dirname "$output")"
jq -n --arg image "$repository@$digest" --arg digest "$digest" --arg tag "$tag" --arg sourceCommit "$commit" \
  '{image: $image, digest: $digest, tag: $tag, sourceCommit: $sourceCommit}' > "$output"
