#!/usr/bin/env bash
# Builds the source artifact of one commit from a clean checkout, checks it, and packs it. The artifact is what the
# migration tests of every later release run for this commit (see packages/migration-lib/migration/README.md).
#
# Usage: packages/migration-lib/migration/build-source-artifact.sh <commit> <output directory>
#
# The script makes a fresh worktree of the commit, installs and builds it with `pnpm bootstrap` and the commit's own
# pinned Aztec toolchain, generates the E2E runtime and builds Oxide's e2e harness on it, stages the runner with a copy
# of what it reads, removes the worktree, checks that the stage runs without it, and writes
# `oxide-source-<commit>-<platform>.tar.zst` with its sha256. Add the printed entry to
# packages/migration-lib/migration/sources.json and publish the file at the list's `artifactBaseUrl`. In CI,
# `pnpm bootstrap` needs OXIDE_PAT to check out vendor/oxide.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <commit> <output directory>" >&2
  exit 2
fi

repo=$(git rev-parse --show-toplevel)
commit=$(git -C "$repo" rev-parse --verify "$1^{commit}")
mkdir -p "$2"
out=$(cd "$2" && pwd)

# The work directory stays short: native Aztec services in the build and the check put Unix sockets under it, and a
# socket path must stay under about 100 bytes.
work=$(mktemp -d /tmp/oxide-source-artifact-XXXXXX)
cleanup() {
  git -C "$repo" worktree remove --force "$work/checkout" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

echo "Checking out $commit into a clean worktree"
git -C "$repo" worktree add --detach "$work/checkout" "$commit"
checkout="$work/checkout"

# The commit's own toolchain, the one its `update-versions` script pins, named explicitly, so a cache or the current
# `aztec-up use` cannot change it.
AZTEC_TOOLCHAIN_VERSION=$(grep -o -- '--newVersion v\?[0-9a-zA-Z.-]*' "$checkout/package.json" | head -1 | awk '{print $2}' | sed 's/^v//')
toolchain="$HOME/.aztec/versions/$AZTEC_TOOLCHAIN_VERSION"
if [ ! -x "$toolchain/bin/aztec" ]; then
  echo "Install the commit's toolchain first: aztec-up install $AZTEC_TOOLCHAIN_VERSION" >&2
  exit 1
fi
export PATH="$toolchain/bin:$PATH"

echo "Installing and building $commit with Aztec $AZTEC_TOOLCHAIN_VERSION"
# Oxide's e2e harness reads the generated @oxide/noir-contracts.js, which the E2E runtime (e2e-world/prepare.sh) writes.
(cd "$checkout" && pnpm bootstrap build:packages && packages/tooling/sandbox-env/scripts/e2e-world/prepare.sh &&
  pnpm --filter '{packages/oxide-build}' build:e2e-harness)

"$checkout/packages/migration-lib/migration/stage-source-artifact.sh" "$checkout" "$work/stage"

# The stage checked itself beside the worktree. Without it, the stage's own copy checks it again, so nothing the runner
# reads stays behind in the worktree.
git -C "$repo" worktree remove --force "$checkout"
"$work/stage/bin/node" --conditions=source \
  --import="$work/stage/checkout/packages/app-e2e/node_modules/tsx/dist/esm/index.mjs" \
  "$work/stage/checkout/packages/migration-lib/src/check_artifact.ts" "$work/stage"

platform=$(node -p 'process.platform + "-" + process.arch')
file="oxide-source-$commit-$platform.tar.zst"
echo "Packing $file"
tar -C "$work/stage" -cf - . | zstd -T0 -12 -q -o "$out/$file"
sha256=$(sha256sum "$out/$file" | cut -d' ' -f1)
echo "$sha256  $file" > "$out/$file.sha256"
# The commit's own staging script sets the protocols of its runner, so the entry takes the highest one from the manifest.
protocol=$(node -p 'Math.max(...JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).protocols)' \
  "$work/stage/artifact.json")

cat <<JSON
Built $out/$file ($(du -h "$out/$file" | cut -f1)). Its entry for packages/migration-lib/migration/sources.json:
  {
    "id": "<name>",
    "kind": "inter-rollup",
    "oxideCommit": "$commit",
    "aztecVersion": "$AZTEC_TOOLCHAIN_VERSION",
    "protocol": $protocol,
    "portals": ["dai"],
    "artifact": { "file": "$file", "sha256": "$sha256" }
  }
JSON
