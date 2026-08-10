#!/usr/bin/env bash
# Select the highest installed Xcode 26 and emit a compact toolchain fingerprint (e.g.
# "26.4-17E100") for cache keys. python3 sorts the version components numerically, which
# avoids both the `ls`-under-pipefail pitfall and any `sort -V` portability argument.

set -euo pipefail

: "${GITHUB_OUTPUT:?GITHUB_OUTPUT not set — run inside GitHub Actions}"

XCODE=$(python3 - <<'PY'
import glob, os, re
cands = glob.glob("/Applications/Xcode_26*.app")
cands.sort(key=lambda p: tuple(int(x) for x in re.findall(r"\d+", os.path.basename(p))))
print(cands[-1] if cands else "")
PY
)

if [ -z "${XCODE}" ]; then
  echo "::warning::No Xcode 26 found; falling back to runner default"
else
  sudo xcode-select -s "${XCODE}"
  echo "Selected: ${XCODE}"
  xcodebuild -version
fi

VER=$(xcodebuild -version | awk 'NR==1{v=$2} NR==2{b=$3} END{print v"-"b}')
echo "version=${VER}" >> "${GITHUB_OUTPUT}"
