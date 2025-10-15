#!/usr/bin/env sh

set -e

BUILD_TARGET="${1:-ios_sim}"

case "$BUILD_TARGET" in
  "ios_sim")
    RUST_TARGET="aarch64-apple-ios-sim"
    DEPLOYMENT_TARGET_VAR="IPHONEOS_DEPLOYMENT_TARGET"
    DEPLOYMENT_TARGET_VALUE="15.1"
    BUILD_MODE="debug"
    SDK_PATH=$(xcrun --sdk iphonesimulator --show-sdk-path)
    ;;
  "ios")
    RUST_TARGET="aarch64-apple-ios"
    DEPLOYMENT_TARGET_VAR="IPHONEOS_DEPLOYMENT_TARGET"
    DEPLOYMENT_TARGET_VALUE="15.1"
    BUILD_MODE="release"
    SDK_PATH=$(xcrun --sdk iphoneos --show-sdk-path)
    ;;
  *)
    echo "Usage: $0 [ios_sim|ios]" && exit 1
    ;;
esac

echo "🚀 Building ACVMRN for $BUILD_TARGET ($RUST_TARGET)"

XCODE_CLANG=$(xcrun --find clang)
XCODE_CLANGXX=$(xcrun --find clang++)

if command -v sccache >/dev/null 2>&1; then
  export RUSTC_WRAPPER=sccache
  export CC="sccache $XCODE_CLANG"
  export CXX="sccache $XCODE_CLANGXX"
else
  export CC="$XCODE_CLANG"
  export CXX="$XCODE_CLANGXX"
fi

unset LDFLAGS
unset CFLAGS
unset CXXFLAGS

CONSERVATIVE_JOBS=16
export CARGO_BUILD_JOBS=$CONSERVATIVE_JOBS

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
RUST_DIR="$ROOT_DIR/native/rust"
OUT_UNIVERSAL_DIR="$ROOT_DIR/build/$RUST_TARGET/$BUILD_MODE"
XCFRAMEWORK_DIR="$ROOT_DIR/XCFrameworks"

mkdir -p "$OUT_UNIVERSAL_DIR" "$XCFRAMEWORK_DIR"

echo "🔨 Cargo build ($RUST_TARGET, $BUILD_MODE)"
eval "$DEPLOYMENT_TARGET_VAR=$DEPLOYMENT_TARGET_VALUE cargo build --manifest-path \"$RUST_DIR/Cargo.toml\" --target $RUST_TARGET ${BUILD_MODE:+--$BUILD_MODE} --jobs $CONSERVATIVE_JOBS"

LIB_PATH="$RUST_DIR/target/$RUST_TARGET/$BUILD_MODE/libacvmrn.a"
if [ ! -f "$LIB_PATH" ]; then
  echo "❌ Missing lib at $LIB_PATH" && exit 1
fi

cp "$LIB_PATH" "$OUT_UNIVERSAL_DIR/"

echo "📦 Creating XCFramework"
FRAME_NAME="ACVMRN"
IOS_LIB="$ROOT_DIR/build/aarch64-apple-ios/release/libacvmrn.a"
SIM_LIB="$ROOT_DIR/build/aarch64-apple-ios-sim/debug/libacvmrn.a"

if [ -f "$IOS_LIB" ] && [ -f "$SIM_LIB" ]; then
  xcodebuild -create-xcframework \
    -library "$IOS_LIB" -headers "$RUST_DIR/include" \
    -library "$SIM_LIB" -headers "$RUST_DIR/include" \
    -output "$XCFRAMEWORK_DIR/$FRAME_NAME.xcframework"
else
  echo "ℹ️ Build both ios and ios_sim to produce a full XCFramework"
fi

echo "✅ Done"


