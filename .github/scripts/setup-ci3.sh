#!/usr/bin/env bash
# Check out the public ci3 submodule and put the yq that ci3 reads .test_patterns.yml with on PATH.
# ci3 brings its own GNU parallel on GitHub runners (ci3/bin).
#
# Usage: setup-ci3.sh

set -euo pipefail

: "${GITHUB_PATH:?GITHUB_PATH not set — run inside GitHub Actions}"

git submodule update --init --depth 1 ci3
command -v jq >/dev/null || { echo "ci3 needs jq on the runner" >&2; exit 1; }

if yq --version 2>/dev/null | grep -q mikefarah; then
  exit 0
fi
version=v4.54.1
sha256=8e34fc298390875de416e6a4afcb8cabeceb25d9aa8506c1a2f9353cf702ea5f
[ "$(uname -m)" = x86_64 ] || { echo "setup-ci3.sh pins yq for x86_64 only" >&2; exit 1; }
bin="${RUNNER_TEMP:?}/ci3-bin"
mkdir -p "$bin"
curl -fsSL --retry 3 -o "$bin/yq" "https://github.com/mikefarah/yq/releases/download/$version/yq_linux_amd64"
echo "$sha256  $bin/yq" | sha256sum -c -
chmod +x "$bin/yq"
echo "$bin" >> "$GITHUB_PATH"
