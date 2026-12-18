#!/usr/bin/env bash
# Builds the aztec-rs PXE for the iOS app on macOS: NativePxeCore.xcframework, from the release static
# library for aarch64-apple-ios and aarch64-apple-ios-sim, its UniFFI Swift, and the PXE's artifact
# bundle, all into the wallet-engine module's git-ignored files, which its podspec reads
# (internal-docs/mobile/native-pxe.md). Needs Xcode, rustup's two iOS targets, and ARTIFACTS: an
# aztec-rs artifact bundle, which `pnpm -C tools/vectors artifacts` makes in an aztec-rs checkout.
set -euo pipefail

cd "$(dirname "$0")"
./patch-aztec-rs.sh
: "${ARTIFACTS:?set ARTIFACTS to an aztec-rs artifact bundle}"
OUT=../modules/wallet-engine/ios
TARGETS="aarch64-apple-ios aarch64-apple-ios-sim"
# An OpenSSL in the environment makes libsqlite3-sys link libcrypto instead of CommonCrypto.
# shellcheck disable=SC2046
unset $(env | grep -o -E "^[A-Z0-9_]*OPENSSL_(DIR|LIB_DIR|INCLUDE_DIR)=" | tr -d =) 2>/dev/null || true
export IPHONEOS_DEPLOYMENT_TARGET=18.4 CARGO_INCREMENTAL=0

for target in $TARGETS; do
  cargo rustc --locked --release --lib --crate-type staticlib --target "$target"
done
GENERATED=target/generated
rm -rf "$GENERATED" "$OUT/NativePxeCore.xcframework" "$OUT/NativePxe.swift" "$OUT/native-pxe-artifacts"
cargo run --locked --quiet --features bindgen --bin uniffi-bindgen -- generate \
  --library target/aarch64-apple-ios-sim/release/libnative_pxe.a --language swift --no-format \
  --out-dir "$GENERATED"
mkdir -p "$GENERATED/include"
cp "$GENERATED/NativePxeCore.h" "$GENERATED/include/"
cp "$GENERATED/NativePxeCore.modulemap" "$GENERATED/include/module.modulemap"
args=()
for target in $TARGETS; do
  args+=(-library "target/$target/release/libnative_pxe.a" -headers "$GENERATED/include")
done
xcodebuild -create-xcframework "${args[@]}" -output "$OUT/NativePxeCore.xcframework"
cp "$GENERATED/NativePxe.swift" "$OUT/NativePxe.swift"
cp -R "$ARTIFACTS" "$OUT/native-pxe-artifacts"
du -sh "$OUT/NativePxeCore.xcframework" "$OUT/native-pxe-artifacts"
