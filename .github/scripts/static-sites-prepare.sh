#!/usr/bin/env bash
# Build a package and its declared dependency closure.
set -euo pipefail
PACKAGE_PATH="${1:?package path required}"
PACKAGE_PATH="${PACKAGE_PATH%/}"
package="$(jq -er .name "$PACKAGE_PATH/package.json")"
pnpm install --frozen-lockfile --filter "$package..."
pnpm --filter "$package..." --workspace-concurrency=1 run build
[ -f "$PACKAGE_PATH/dist/index.html" ] || { echo "Missing build for $PACKAGE_PATH" >&2; exit 1; }
