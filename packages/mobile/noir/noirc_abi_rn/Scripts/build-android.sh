#!/bin/bash
# Build libnoirc_abi_rn.a for Android ABIs via cargo-ndk.
# Usage: ./build-android.sh [arm64|x86_64|all]   (default: all)
# Output: native/Android/libs/<abi>/libnoirc_abi_rn.a, consumed by android/CMakeLists.txt.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PKG_DIR/native"

FILTER="${1:-all}"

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

if ! command -v cargo-ndk >/dev/null 2>&1; then
  echo "❌ Error: cargo-ndk not installed. Run: cargo install cargo-ndk"
  exit 1
fi

MIN_SDK=24

build_abi() {
  local abi="$1" triple="$2"
  echo "🔨 Building $abi ($triple, release)..."
  (cd rust && rustup run 1.89.0 cargo ndk -t "$abi" -P "$MIN_SDK" build --release)

  local lib="rust/target/$triple/release/libnoirc_abi_rn.a"
  if [ ! -f "$lib" ]; then
    echo "❌ Error: Library not found at $lib"
    exit 1
  fi
  mkdir -p "Android/libs/$abi"
  cp "$lib" "Android/libs/$abi/libnoirc_abi_rn.a"
  echo "✅ $abi → Android/libs/$abi/libnoirc_abi_rn.a ($(du -h "$lib" | cut -f1))"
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
