#!/usr/bin/env bash
# Builds libtransfer_check.so for the Android app and generates its Kotlin bindings, both into the
# wallet-engine module's git-ignored transfer-check/ folder, which its build.gradle reads.
# Needs: rustup targets aarch64-linux-android and x86_64-linux-android, cargo-ndk, and the NDK the
# app builds with (react-native's ndkVersion).
set -euo pipefail

cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
export ANDROID_HOME="$SDK"
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
  if [ -n "${ANDROID_NDK_LATEST_HOME:-}" ]; then
    export ANDROID_NDK_HOME="$ANDROID_NDK_LATEST_HOME"
  elif [ -d "$SDK/ndk/27.1.12297006" ]; then
    export ANDROID_NDK_HOME="$SDK/ndk/27.1.12297006"
  fi
fi
OUT=../modules/wallet-engine/android/transfer-check

rm -rf "$OUT"
# Platform 28 is the app's minSdkVersion. Enforce 16 KB ELF page alignment for Android 15+ devices.
RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C link-arg=-Wl,-z,max-page-size=16384" \
  cargo ndk -t arm64-v8a -t x86_64 -P 28 -o "$OUT/jniLibs" build --release --lib
# The release .so is stripped of the UniFFI metadata, so the bindings come from an unstripped host build.
cargo build --lib
LIB=target/debug/libtransfer_check.dylib
[ -f "$LIB" ] || LIB=target/debug/libtransfer_check.so
cargo run --quiet --features bindgen --bin uniffi-bindgen -- generate --library "$LIB" \
  --language kotlin --out-dir "$OUT/kotlin" --no-format
ls -l "$OUT"/jniLibs/*/libtransfer_check.so
