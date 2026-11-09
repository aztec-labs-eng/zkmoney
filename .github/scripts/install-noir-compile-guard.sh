#!/usr/bin/env bash
# Puts noir-compile-guard.sh in front of aztec, aztec-nargo and nargo in the directory it is given. With no directory
# it uses RUNNER_TEMP and adds it to GITHUB_PATH for every later step of the job. Run it after the Aztec toolchain's
# own GITHUB_PATH entries: the last entry is searched first.
set -euo pipefail

if [ $# -eq 0 ]; then
  : "${GITHUB_PATH:?GITHUB_PATH not set — pass a directory, or run inside GitHub Actions}"
  dir="${RUNNER_TEMP:?RUNNER_TEMP not set — run inside GitHub Actions}/noir-compile-guard"
else
  dir=$1
fi
guard=$(cd "$(dirname "$0")" && pwd -P)/noir-compile-guard.sh
mkdir -p "$dir"
for tool in aztec aztec-nargo nargo; do
  ln -sfn "$guard" "$dir/$tool"
done
[ $# -gt 0 ] || echo "$dir" >>"$GITHUB_PATH"
