#!/usr/bin/env bash
# Runs this repository's ci3 build on a remote ci3 EC2 build instance, or locally in Docker.
# Usage: ./ci.sh <cmd>
#   fast | full   Start an EC2 instance through ci3's bootstrap_ec2 and run bootstrap ci-<cmd> there.
#   local         Run bootstrap ci-fast in the CI image on this machine.
if [ ! -f "$(git rev-parse --show-toplevel)/ci3/source" ]; then
  echo "ci3 submodule is not initialised. Run: git submodule update --init ci3" >&2
  exit 1
fi
source $(git rev-parse --show-toplevel)/ci3/source

cmd=${1:-}
[ -n "$cmd" ] && shift

case "$cmd" in
  fast | full)
    # denoise runs this in a fresh bash: pipefail keeps the build's exit code through add_timestamps.
    exec denoise "set -o pipefail; bootstrap_ec2 './bootstrap.sh ci-ec2 $cmd' 2>&1 | add_timestamps"
    ;;
  local)
    exec ./bootstrap.sh ci-docker ci-fast
    ;;
  *)
    echo "usage: ./ci.sh fast|full|local" >&2
    exit 1
    ;;
esac
