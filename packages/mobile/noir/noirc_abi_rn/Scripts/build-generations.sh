#!/usr/bin/env bash
# Build both generations' noirc_abi toolchains as per-generation dynamic
# frameworks. Mirrors bb-rn.js/native/Scripts/build-generations.sh.
#
# Runs AFTER the static build (build-noirc-abi-dev-cache.sh ios_sim && … ios)
# has produced XCFrameworks/NoircAbiRN.xcframework:
#
#   NoircAbiRN_v4.xcframework — wraps the current static build (noir 1d9727a6, v4.3.0).
#   NoircAbiRN_v5.xcframework — builds native/rust-v5 (noir c57152f9,
#     aztec 5.0.0-nightly.20260708) for device + simulator, then wraps it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
V5_CRATE="$ROOT/native/rust-v5"
RUST_TOOLCHAIN="1.89.0"
export IPHONEOS_DEPLOYMENT_TARGET="15.1"

echo "──────────────────────────────────────────────"
echo "🏗  Generation v4: wrapping current static NoircAbiRN build"
echo "──────────────────────────────────────────────"
"$ROOT/Scripts/build-dynamic-framework.sh" v4

echo "──────────────────────────────────────────────"
echo "🏗  Generation v5: building $V5_CRATE"
echo "──────────────────────────────────────────────"
[ -d "$V5_CRATE" ] || { echo "❌ $V5_CRATE missing"; exit 1; }
cd "$V5_CRATE"
for TARGET in aarch64-apple-ios aarch64-apple-ios-sim; do
  echo "📦 cargo build --release --target $TARGET"
  rustup run "$RUST_TOOLCHAIN" cargo build --release --target "$TARGET"
done

"$ROOT/Scripts/build-dynamic-framework.sh" v5 \
  "$V5_CRATE/target/aarch64-apple-ios/release/libnoirc_abi_rn.a" \
  "$V5_CRATE/target/aarch64-apple-ios-sim/release/libnoirc_abi_rn.a"

echo "✅ generations built:"
ls -d "$ROOT/XCFrameworks/"NoircAbiRN_v*.xcframework
