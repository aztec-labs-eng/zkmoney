#!/usr/bin/env bash
# The image recipes of the Oxide periphery services, in packages/backend/images.json: each names its Dockerfile, its
# stage, its package directory and its size limit.

images_file=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd -P)/packages/backend/images.json

# service_build_args SERVICE: the docker buildx build arguments of SERVICE's recipe, one per line, with the Dockerfile
# relative to the repository root.
service_build_args() {
  jq -er --arg service "$1" '
    .[$service] // error("packages/backend/images.json has no recipe for \($service)")
    | (.dockerfile // error("\($service) has no dockerfile")) as $file
    | (.target // error("\($service) has no target")) as $target
    | (.dir // error("\($service) has no dir")) as $dir
    | (.maxBytes // error("\($service) has no maxBytes")) as $max
    | "--file", $file, "--target", $target, "--build-arg", "SERVICE_DIR=\($dir)", "--build-arg", "MAX_BYTES=\($max)"
  ' "$images_file"
}
