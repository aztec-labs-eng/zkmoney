#!/usr/bin/env bash
# Assert the three built frameworks are present, so a broken build or a bad cache restore
# fails here rather than as an opaque link error later.

set -euo pipefail

FW=packages/mobile/aztec/bb-rn.js/native/Frameworks
bad=0

for p in \
  "${FW}/BBRN.xcframework/ios-simulator-arm64/libBBRNLib.a" \
  "${FW}/BBRN_v4.xcframework/ios-arm64-simulator/BBRN_v4.framework" \
  "${FW}/BBRN_v5.xcframework/ios-arm64-simulator/BBRN_v5.framework"; do
  if [ ! -e "$p" ]; then
    echo "::error::$p missing — framework build or cache restore is broken"
    bad=1
  fi
done

if [ "${bad}" -ne 0 ]; then
  find "${FW}" -maxdepth 3 2>/dev/null || true
  exit 1
fi
