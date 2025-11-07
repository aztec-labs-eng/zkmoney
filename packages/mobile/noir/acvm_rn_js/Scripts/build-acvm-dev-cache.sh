#!/usr/bin/env sh

set -e

# Build target: mac | ios_sim | ios
BUILD_TARGET="${1:-ios_sim}"

case "$BUILD_TARGET" in
  "mac")
    RUST_TARGET="aarch64-apple-darwin"
    DEPLOYMENT_TARGET_VAR="MACOSX_DEPLOYMENT_TARGET"
    DEPLOYMENT_TARGET_VALUE="15"
    BUILD_MODE="debug"
    TARGET_NAME="macOS"
    ;;
  "ios_sim")
    RUST_TARGET="aarch64-apple-ios-sim"
    DEPLOYMENT_TARGET_VAR="IPHONEOS_DEPLOYMENT_TARGET"
    DEPLOYMENT_TARGET_VALUE="15.1"
    BUILD_MODE="release"
    TARGET_NAME="iOS Simulator"
    SDK_PATH=$(xcrun --sdk iphonesimulator --show-sdk-path)
    ;;
  "ios")
    RUST_TARGET="aarch64-apple-ios"
    DEPLOYMENT_TARGET_VAR="IPHONEOS_DEPLOYMENT_TARGET"
    DEPLOYMENT_TARGET_VALUE="15.1"
    BUILD_MODE="release"
    TARGET_NAME="iOS Device"
    SDK_PATH=$(xcrun --sdk iphoneos --show-sdk-path)
    ;;
  *)
    echo "❌ Error: Invalid build target '$BUILD_TARGET'"
    echo "Usage: $0 [mac|ios_sim|ios]" && exit 1
    ;;
esac

echo "🚀 Building ACVMRN for $TARGET_NAME ($RUST_TARGET) with caching priority..."

# System info
CPU_CORES=$(sysctl -n hw.ncpu)
MEMORY_GB=$(( $(sysctl -n hw.memsize) / 1024 / 1024 / 1024 ))
echo "💻 CPU: $CPU_CORES cores, RAM: ${MEMORY_GB}GB"
echo "🔧 Mode: $BUILD_MODE | Target: $RUST_TARGET"

# Rust-only caching
if command -v sccache >/dev/null 2>&1; then
  echo "✅ sccache detected"
  export RUSTC_WRAPPER=sccache
  export SCCACHE_CACHE_SIZE="${SCCACHE_CACHE_SIZE:-10G}"
  export SCCACHE_DIR="${SCCACHE_DIR:-$HOME/.cache/sccache}"
  sccache --show-stats || true
else
  echo "ℹ️ sccache not found; install with 'brew install sccache' for faster rebuilds"
fi

# Help Apple targets locate SDK (if any)
if [ -n "$SDK_PATH" ]; then
  export SDKROOT="$SDK_PATH"
fi

# Avoid polluted env
unset LDFLAGS
unset CFLAGS
unset CXXFLAGS

# Set explicit deployment target for C/C++ code
if [ "$BUILD_TARGET" = "ios" ]; then
  export CFLAGS="-mios-version-min=15.1"
  export CXXFLAGS="-mios-version-min=15.1"
  export LDFLAGS="-mios-version-min=15.1"
elif [ "$BUILD_TARGET" = "ios_sim" ]; then
  export CFLAGS="-mios-simulator-version-min=15.1"
  export CXXFLAGS="-mios-simulator-version-min=15.1"
  export LDFLAGS="-mios-simulator-version-min=15.1"
fi

# Reasonable parallelism
CONSERVATIVE_JOBS=24
export CARGO_BUILD_JOBS=$CONSERVATIVE_JOBS
export RUSTFLAGS="-C target-cpu=native"

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
RUST_DIR="$ROOT_DIR/native/rust"
OUT_UNIVERSAL_DIR="$ROOT_DIR/build/$RUST_TARGET/$BUILD_MODE"
XCFRAMEWORK_DIR="$ROOT_DIR/XCFrameworks"
INCLUDE_DIR="$RUST_DIR/include"

# Guard: ensure acvm-repo exists at expected location
ACVM_REPO_DIR="$ROOT_DIR/../acvm-repo"
if [ ! -d "$ACVM_REPO_DIR" ]; then
  echo "❌ Expected ACVM repo at: $ACVM_REPO_DIR"
  echo "   Fix Cargo.toml paths or move acvm-repo under packages/mobile/acvm-repo"
  exit 1
fi

mkdir -p "$OUT_UNIVERSAL_DIR" "$XCFRAMEWORK_DIR" "$INCLUDE_DIR"

echo "🔨 Cargo build ($RUST_TARGET, $BUILD_MODE)"
start_time=$(date +%s)
if [ "$BUILD_MODE" = "release" ]; then
  CARGO_FLAGS="--release"
else
  CARGO_FLAGS=""
fi
eval "$DEPLOYMENT_TARGET_VAR=$DEPLOYMENT_TARGET_VALUE cargo +nightly build --manifest-path \"$RUST_DIR/Cargo.toml\" --target $RUST_TARGET $CARGO_FLAGS --jobs $CONSERVATIVE_JOBS"
end_time=$(date +%s)
build_duration=$((end_time - start_time))

LIB_PATH="$RUST_DIR/target/$RUST_TARGET/$BUILD_MODE/libacvmrn.a"
if [ ! -f "$LIB_PATH" ]; then
  echo "❌ Missing lib at $LIB_PATH" && exit 1
fi

cp "$LIB_PATH" "$OUT_UNIVERSAL_DIR/"
echo "✅ Rust build completed in ${build_duration}s"
echo "📦 Copied -> $OUT_UNIVERSAL_DIR/"

echo "📦 Creating XCFramework when slices are available"
FRAME_NAME="ACVMRN"
# iOS device always uses release (production), sim/mac use current BUILD_MODE
IOS_BUILD_MODE="release"
IOS_LIB="$ROOT_DIR/build/aarch64-apple-ios/$IOS_BUILD_MODE/libacvmrn.a"
SIM_LIB="$ROOT_DIR/build/aarch64-apple-ios-sim/$BUILD_MODE/libacvmrn.a"
MAC_LIB="$ROOT_DIR/build/aarch64-apple-darwin/$BUILD_MODE/libacvmrn.a"

if [ -f "$IOS_LIB" ] && [ -f "$SIM_LIB" ]; then
  # Ensure we replace any existing XCFramework to avoid copy failures
  if [ -d "$XCFRAMEWORK_DIR/$FRAME_NAME.xcframework" ]; then
    echo "🧹 Removing existing $XCFRAMEWORK_DIR/$FRAME_NAME.xcframework"
    rm -rf "$XCFRAMEWORK_DIR/$FRAME_NAME.xcframework"
  fi

  CMD=(xcodebuild -create-xcframework \
       -library "$IOS_LIB" -headers "$INCLUDE_DIR" \
       -library "$SIM_LIB" -headers "$INCLUDE_DIR")
  if [ -f "$MAC_LIB" ]; then
    CMD+=(-library "$MAC_LIB" -headers "$INCLUDE_DIR")
  fi
  CMD+=(-output "$XCFRAMEWORK_DIR/$FRAME_NAME.xcframework")
  echo "   Running: ${CMD[*]}"
  "${CMD[@]}"
else
  echo "ℹ️ Build both 'ios' and 'ios_sim' to produce a full iOS XCFramework"
fi

if command -v sccache >/dev/null 2>&1; then
  echo "📊 sccache after build:"
  sccache --show-stats || true
fi

echo "🎉 Done"
echo "💡 Usage:"
echo "   ./Scripts/build-acvm-dev-cache.sh ios_sim"
echo "   ./Scripts/build-acvm-dev-cache.sh ios"
echo "   ./Scripts/build-acvm-dev-cache.sh mac    # optional"


