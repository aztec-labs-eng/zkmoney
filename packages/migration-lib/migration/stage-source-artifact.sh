#!/usr/bin/env bash
# Stages a source artifact from a checkout that `pnpm bootstrap` and `pnpm --filter @obsidion/oxide-build
# build:e2e-harness` built: the checkout's runner (packages/app-e2e/src/migration_runner), which runs with tsx, its
# toolchain's forge and solc, and the Barretenberg reference strings.
#
# Usage: packages/migration-lib/migration/stage-source-artifact.sh [--from-checkout] <built checkout> <new stage directory>
#
# A release artifact runs without its checkout: the stage holds a copy of what the runner reads (runner-files.mjs) in
# the checkout's layout, and the script refuses a stage with a link out of it. A release stages a committed tree.
# `--from-checkout` stages the code under test for the current-code source, in which the current code migrates from
# itself to a second copy of itself. It links the checkout, so it runs only on the machine that staged it, and it
# allows uncommitted changes, because the checkout is not a release and nothing pins it.
set -euo pipefail

from_checkout=0
if [ "${1:-}" = "--from-checkout" ]; then
  from_checkout=1
  shift
fi
if [ "$#" -ne 2 ]; then
  echo "Usage: $0 [--from-checkout] <built checkout> <new stage directory>" >&2
  exit 2
fi
checkout=$(cd "$1" && pwd -P)
stage=$2
if [ -e "$stage" ]; then
  echo "The stage directory $stage exists. Give a new directory." >&2
  exit 1
fi
if [ "$from_checkout" = 0 ] && ! git -C "$checkout" diff --quiet HEAD --; then
  echo "The checkout has uncommitted changes, and a release stages a committed tree." >&2
  exit 1
fi

aztec_version=$(grep -m 1 '"update-versions":' "$checkout/package.json" | grep -o -- "--newVersion [0-9a-zA-Z.-]*" |
  awk '{print $2}' | sed 's/^v//')
toolchain="$HOME/.aztec/versions/$aztec_version"
if [ ! -x "$toolchain/internal-bin/forge" ]; then
  echo "The Aztec toolchain $aztec_version is not installed. Run: aztec-up install $aztec_version" >&2
  exit 1
fi

commit=$(git -C "$checkout" rev-parse HEAD)
app=packages/app-e2e
tsx=$app/node_modules/tsx/dist/esm/index.mjs
if [ ! -f "$checkout/$tsx" ]; then
  echo "The checkout has no tsx at $checkout/$tsx. Run pnpm install first." >&2
  exit 1
fi
if [ ! -d "$checkout/vendor/oxide/yarn-project/end-to-end/dest" ]; then
  echo "The checkout has no built e2e harness. Run: pnpm --filter @obsidion/oxide-build build:e2e-harness" >&2
  exit 1
fi

# The Aztec L1 deploy runs forge, and forge needs the solc release that the Aztec L1 contracts pin. The artifact
# bundles it, so forge never downloads a compiler.
foundry_toml=$(ls "$checkout"/node_modules/.pnpm/@aztec-foundation+l1-artifacts@*/node_modules/@aztec-foundation/l1-artifacts/l1-contracts/foundry.toml | head -1)
solc_version=$(sed -n 's/^solc_version = "\(.*\)"$/\1/p' "$foundry_toml")
if [ -z "$solc_version" ]; then
  echo "$foundry_toml pins no solc_version." >&2
  exit 1
fi
# Forge installs the pinned solc for the host platform, without a build. Its installer uses ~/.svm when that directory
# exists, so the path is the same on every platform.
mkdir -p "$HOME/.svm"
for attempt in 1 2 3; do
  if "$toolchain/internal-bin/forge" compiler resolve --root "$(dirname "$foundry_toml")" >/dev/null; then
    break
  fi
  if [ "$attempt" = 3 ]; then
    echo "Forge failed 3 times to install solc $solc_version." >&2
    exit 1
  fi
  echo "Forge failed to install solc $solc_version. Trying again." >&2
done
solc_bin="$HOME/.svm/$solc_version/solc-$solc_version"
if [ ! -x "$solc_bin" ]; then
  echo "Forge installed no solc $solc_version at $solc_bin." >&2
  exit 1
fi

node_bin=$(node -p process.execPath)
if [ "$("$node_bin" -p 'process.versions.node.split(".")[0]')" != "24" ]; then
  echo "Stage with Node 24, the version that the workspace targets. Found $("$node_bin" --version)." >&2
  exit 1
fi
platform=$("$node_bin" -p 'process.platform + "-" + process.arch')

echo "Staging the checkout at $commit on Aztec $aztec_version ($platform) into $stage"
mkdir -p "$stage/bin" "$stage/toolchain"
cp "$node_bin" "$stage/bin/node"
# The Aztec L1 deploy runs forge with the bundled solc. The runner never starts anvil: the host owns the L1.
cp "$toolchain/internal-bin/forge" "$stage/toolchain/forge"
cp "$solc_bin" "$stage/toolchain/solc"
if [ "$from_checkout" = 1 ]; then
  ln -s "$checkout" "$stage/checkout"
else
  mkdir "$stage/checkout"
  node "$checkout/packages/migration-lib/migration/runner-files.mjs" "$checkout" |
    tar -C "$checkout" -cf - --files-from=- | tar -C "$stage/checkout" -xf -
  # The copy keeps pnpm's links, which must all resolve inside the stage.
  node -e '
    const { lstatSync, readdirSync, readlinkSync } = require("node:fs")
    const { dirname, join, resolve, sep } = require("node:path")
    const root = resolve(process.argv[1]) + sep
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isSymbolicLink()) {
          const target = resolve(dirname(path), readlinkSync(path))
          if (!target.startsWith(root)) throw new Error(path + " links out of the stage, to " + target)
        } else if (entry.isDirectory()) walk(path)
      }
    }
    walk(process.argv[1])' "$stage/checkout"
fi
# The CRS cache outlives the stage, so a later staging on this machine, or a CI cache restore, skips the download.
crs_cache="$HOME/.cache/oxide-migration/crs"
for attempt in 1 2 3; do
  if CRS_PATH="$crs_cache" "$stage/bin/node" --import="$checkout/$tsx" "$checkout/$app/src/migration_runner/prepare_crs.ts"; then
    break
  fi
  if [ "$attempt" = 3 ]; then
    echo "The CRS download failed 3 times." >&2
    exit 1
  fi
  echo "The CRS download failed. Trying again." >&2
done
cp -R "$crs_cache" "$stage/crs"

cat > "$stage/artifact.json" <<JSON
{
  "format": 1,
  "oxideCommit": "$commit",
  "aztecVersion": "$aztec_version",
  "protocols": [1, 2],
  "platform": "$platform",
  "command": [
    "./bin/node",
    "--no-warnings",
    "--conditions=source",
    "--import=./checkout/$tsx",
    "./checkout/$app/src/migration_runner/main.ts"
  ],
  "env": {
    "FORGE_BIN": "\${ARTIFACT_ROOT}/toolchain/forge",
    "FOUNDRY_SOLC": "\${ARTIFACT_ROOT}/toolchain/solc",
    "FOUNDRY_OFFLINE": "true",
    "CRS_PATH": "\${ARTIFACT_ROOT}/crs",
    "OXIDE_MIGRATION_RUNNER_COMMIT": "$commit",
    "OXIDE_MIGRATION_RUNNER_AZTEC_VERSION": "$aztec_version",
    "LOG_LEVEL": "info",
    "NODE_BACKEND": "js"
  }
}
JSON

"$stage/bin/node" --conditions=source --import="$checkout/$tsx" \
  "$checkout/packages/migration-lib/src/check_artifact.ts" "$stage"
du -sh "$stage"
