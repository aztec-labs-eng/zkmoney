#!/usr/bin/env bash
# Builds the aztec-rs PXE for the Android app: libnative_pxe.so for each ABI, its UniFFI Kotlin, and
# the PXE's artifact bundle, all into the wallet-engine module's git-ignored native-pxe/ folder, which
# its build.gradle reads (internal-docs/mobile/native-pxe.md).
# Needs: rustup targets aarch64-linux-android and x86_64-linux-android, cargo-ndk, the NDK,
# BB_ANDROID_DIR, barretenberg built with the NDK, one <abi>/libbb-external.a each (aztec-rs's
# tools/aztec-ffi/build-bb-android.sh), and ARTIFACTS, an aztec-rs artifact bundle.
set -euo pipefail

cd "$(dirname "$0")"
./patch-aztec-rs.sh
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
export ANDROID_HOME="$SDK"
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
  if [ -n "${ANDROID_NDK_LATEST_HOME:-}" ]; then
    export ANDROID_NDK_HOME="$ANDROID_NDK_LATEST_HOME"
  elif [ -d "$SDK/ndk/27.1.12297006" ]; then
    export ANDROID_NDK_HOME="$SDK/ndk/27.1.12297006"
  fi
fi
: "${BB_ANDROID_DIR:?set BB_ANDROID_DIR to the NDK build of barretenberg}"
: "${ARTIFACTS:?set ARTIFACTS to an aztec-rs artifact bundle}"
OUT=../modules/wallet-engine/android/native-pxe
export CARGO_INCREMENTAL=0
# shellcheck disable=SC2046
unset $(env | grep -o -E "^[A-Z0-9_]*OPENSSL_(DIR|LIB_DIR|INCLUDE_DIR)=" | tr -d =) 2>/dev/null || true

rm -rf "$OUT"
# barretenberg links `c++`, which the NDK resolves to libc++_shared.so. This script, first on the
# search path, links the static libc++ instead, so the app ships one library per ABI.
CXX_STATIC=target/cxx-static
mkdir -p "$CXX_STATIC"
echo "INPUT(-lc++_static -lc++abi)" >"$CXX_STATIC/libc++.a"
for abi in arm64-v8a x86_64; do
  # Platform 28 is the app's minSdkVersion. 16 KB pages, which Android 15 devices may use.
  BB_LIB_DIR="$BB_ANDROID_DIR/$abi" \
    RUSTFLAGS="-L native=$PWD/$CXX_STATIC -C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,--no-undefined" \
    cargo ndk -t "$abi" -P 28 -o "$OUT/jniLibs" build --locked --release --lib
done
# The release .so is stripped of the UniFFI metadata, so the bindings come from an unstripped host build.
cargo build --locked --lib
LIB=target/debug/libnative_pxe.dylib
[ -f "$LIB" ] || LIB=target/debug/libnative_pxe.so
cargo run --locked --quiet --features bindgen --bin uniffi-bindgen -- generate --library "$LIB" \
  --language kotlin --out-dir "$OUT/kotlin" --no-format
mkdir -p "$OUT/assets"
cp -R "$ARTIFACTS" "$OUT/assets/native-pxe-artifacts"
ls -l "$OUT"/jniLibs/*/libnative_pxe.so
