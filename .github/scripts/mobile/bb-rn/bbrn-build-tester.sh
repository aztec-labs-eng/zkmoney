#!/usr/bin/env bash
# Build bbrntester for the simulator.
#
# ARCHS=arm64 is load-bearing: against a generic simulator destination there is no active
# device, so Xcode also builds x86_64 and fails to link the arm64-only BBRN.xcframework.

set -euo pipefail

xcodebuild \
  -workspace bbrntester.xcworkspace \
  -scheme bbrntester \
  -configuration Release \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  COMPILER_INDEX_STORE_ENABLE=NO \
  ONLY_ACTIVE_ARCH=YES \
  ARCHS=arm64 \
  EXCLUDED_ARCHS=x86_64 \
  build
