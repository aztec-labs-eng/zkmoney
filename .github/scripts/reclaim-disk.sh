#!/usr/bin/env bash
# Free root-filesystem space by removing toolchains this build never uses, then refuse to
# continue under a floor: a build that starts too low has historically killed the runner
# agent outright, which uploads no log at all.
#
# Usage: [MIN_FREE_GIB=20] reclaim-disk.sh

set -euo pipefail

MIN_FREE_GIB="${MIN_FREE_GIB:-20}"

avail() { df -P "$1" | awk 'NR==2 {printf "%.1f", $4/1048576}'; }

before=$(avail /)
sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup \
            /usr/share/swift /opt/hostedtoolcache/CodeQL /usr/local/share/boost 2>/dev/null || true
after=$(avail /)

echo "::notice title=Root filesystem reclaimed::${before} GiB -> ${after} GiB free on /"

if [ "${after%.*}" -lt "${MIN_FREE_GIB}" ]; then
  echo "::error title=Not enough disk to build::${after} GiB free on /"
  exit 1
fi
