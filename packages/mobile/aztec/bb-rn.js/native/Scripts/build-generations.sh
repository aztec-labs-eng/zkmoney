#!/usr/bin/env bash
# Build both generations' bb toolchains as per-generation dynamic frameworks.
# Runs after build.sh has produced the current static BBRN.xcframework:
#
#   BBRN_v4.xcframework — wraps the current (v4-pinned) static build's slices.
#   BBRN_v5.xcframework — builds native/Rust-v5 (barretenberg-rs
#     5.0.0-nightly.20260701, ported glue; prebuilt bb → fast) for device +
#     simulator, then wraps the cargo outputs.
#
# Note: the v5 crate's acir/acvm git pins still track the v4 noir rev — the
# glue compiles and bb proves, but the matching v5 noir rev should land with
# the full mobile v5 bump (runtime ACIR-format compatibility for real
# app circuits).
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"          # native/
V5_CRATE="$DIR/Rust-v5"
RUST_TOOLCHAIN="1.89.0"
export IPHONEOS_DEPLOYMENT_TARGET="15.1"
export BB_BUILD_TARGET="barretenberg"

echo "──────────────────────────────────────────────"
echo "🏗  Generation v4: wrapping current static build"
echo "──────────────────────────────────────────────"
"$DIR/Scripts/build-dynamic-framework.sh" v4

echo "──────────────────────────────────────────────"
echo "🏗  Generation v5: building $V5_CRATE"
echo "──────────────────────────────────────────────"
[ -d "$V5_CRATE" ] || { echo "❌ $V5_CRATE missing"; exit 1; }
cd "$V5_CRATE"
export BARRETENBERG_VERSION="5.0.0-nightly.20260701"
for TARGET in aarch64-apple-ios aarch64-apple-ios-sim; do
  echo "📦 cargo build --release --target $TARGET"
  rustup run "$RUST_TOOLCHAIN" cargo build --release --target "$TARGET"
done

"$DIR/Scripts/build-dynamic-framework.sh" v5 \
  "$V5_CRATE/target/aarch64-apple-ios/release/libbbrn.a" \
  "$V5_CRATE/target/aarch64-apple-ios-sim/release/libbbrn.a"

echo "✅ generations built:"
ls -d "$DIR/Frameworks/"BBRN_v*.xcframework
