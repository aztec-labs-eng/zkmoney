#!/usr/bin/env bash
# Puts noir-compile-guard.sh in front of aztec, aztec-nargo and nargo for every later step of the job.
# Run it after the Aztec toolchain's own GITHUB_PATH entries: the last entry is searched first.
set -euo pipefail

: "${GITHUB_PATH:?GITHUB_PATH not set — run inside GitHub Actions}"
: "${RUNNER_TEMP:?RUNNER_TEMP not set — run inside GitHub Actions}"

guard=$(cd "$(dirname "$0")" && pwd -P)/noir-compile-guard.sh
dir="$RUNNER_TEMP/noir-compile-guard"
mkdir -p "$dir"
for tool in aztec aztec-nargo nargo; do
  ln -sfn "$guard" "$dir/$tool"
done
echo "$dir" >>"$GITHUB_PATH"
