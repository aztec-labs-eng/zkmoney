#!/bin/bash
# Build libbbrn.a for Android ABIs via cargo-ndk.
#
# Usage: ./build-android.sh [arm64|x86_64|all]   (default: all)
#
# Output: native/Android/libs/<abi>/libbbrn.a, consumed by android/CMakeLists.txt.
# The Rust staticlib bundles the Barretenberg C++ archive (libbb-external.a,
# downloaded per-target by barretenberg-rs's build script) and libdeflate, so a
# single .a per ABI is all the Android build needs — same shape as the iOS
# XCFramework slices produced by build.sh.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NATIVE_DIR="$(dirname "$SCRIPT_DIR")"
cd "$NATIVE_DIR"

FILTER="${1:-all}"

# Resolve BARRETENBERG_VERSION: env override > Nargo.toml tag > error (mirrors build.sh)
if [ -z "${BARRETENBERG_VERSION:-}" ]; then
  NARGO_TOML="$(cd "$NATIVE_DIR/../../../.." && pwd)/contracts/contracts/alpha/alpha_account/Nargo.toml"
  if [ -f "$NARGO_TOML" ]; then
    BARRETENBERG_VERSION=$(grep 'tag = ' "$NARGO_TOML" | head -1 | sed 's/.*tag = "v\{0,1\}\([^"]*\)".*/\1/')
  fi
  if [ -z "${BARRETENBERG_VERSION:-}" ]; then
    echo "❌ Error: BARRETENBERG_VERSION not set and could not be read from Nargo.toml"
    exit 1
  fi
fi
echo "📌 Barretenberg version: $BARRETENBERG_VERSION"

# NDK detection: ANDROID_NDK_HOME > newest under the SDK dir
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
  SDK_DIR="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  if [ -d "$SDK_DIR/ndk" ]; then
    ANDROID_NDK_HOME="$SDK_DIR/ndk/$(ls "$SDK_DIR/ndk" | sort -V | tail -1)"
    export ANDROID_NDK_HOME
  fi
fi
if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "$ANDROID_NDK_HOME" ]; then
  echo "❌ Error: ANDROID_NDK_HOME not set and no NDK found under the Android SDK"
  exit 1
fi
echo "🤖 NDK: $ANDROID_NDK_HOME"

if ! command -v cargo-ndk >/dev/null 2>&1; then
  echo "❌ Error: cargo-ndk not installed. Run: cargo install cargo-ndk"
  exit 1
fi

MIN_SDK=24

build_abi() {
  local abi="$1" triple="$2"
  echo "🔨 Building $abi ($triple, release)..."
  (cd Rust && BB_BUILD_TARGET=barretenberg BARRETENBERG_VERSION="$BARRETENBERG_VERSION" \
    rustup run 1.89.0 cargo ndk -t "$abi" -P "$MIN_SDK" build --release)

  local lib="Rust/target/$triple/release/libbbrn.a"
  if [ ! -f "$lib" ]; then
    echo "❌ Error: Library not found at $lib"
    exit 1
  fi
  mkdir -p "Android/libs/$abi"
  cp "$lib" "Android/libs/$abi/libbbrn.a"
  echo "✅ $abi → Android/libs/$abi/libbbrn.a ($(du -h "$lib" | cut -f1))"
}

case "$FILTER" in
  arm64)  build_abi arm64-v8a aarch64-linux-android ;;
  x86_64) build_abi x86_64 x86_64-linux-android ;;
  all)
    build_abi arm64-v8a aarch64-linux-android
    build_abi x86_64 x86_64-linux-android
    ;;
  *)
    echo "Usage: $0 [arm64|x86_64|all]"
    exit 1
    ;;
esac

echo "🎉 Android native build complete"
