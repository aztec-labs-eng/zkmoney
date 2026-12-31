#!/usr/bin/env bash
# Builds the library as a static framework for the iOS app, for iPhones and the simulator, and
# generates its Swift bindings, both into the wallet-engine module's git-ignored ios/transfer-check/
# folder, which its podspec reads.
# Needs: rustup targets aarch64-apple-ios and aarch64-apple-ios-sim, and Xcode.
set -euo pipefail

cd "$(dirname "$0")"
OUT=../modules/wallet-engine/ios/transfer-check
WORK=target/ios
# The app's minimum iOS (WalletEngine.podspec).
export IPHONEOS_DEPLOYMENT_TARGET=18.4

rm -rf "$OUT" "$WORK"
# The release library is stripped of the UniFFI metadata, so the bindings come from a host build.
cargo build --lib
cargo run --quiet --features bindgen --bin uniffi-bindgen -- generate \
  --library target/debug/libtransfer_check.dylib --language swift --out-dir "$WORK/swift" --no-format

frameworks=()
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  cargo rustc --lib --release --target "$target" --crate-type staticlib
  fw="$WORK/$target/transfer_checkFFI.framework"
  mkdir -p "$fw/Headers" "$fw/Modules"
  cp "target/$target/release/libtransfer_check.a" "$fw/transfer_checkFFI"
  cp "$WORK/swift/transfer_checkFFI.h" "$fw/Headers/"
  printf 'framework module transfer_checkFFI {\n  umbrella header "transfer_checkFFI.h"\n  export *\n}\n' \
    > "$fw/Modules/module.modulemap"
  cat > "$fw/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>transfer_checkFFI</string>
  <key>CFBundleIdentifier</key><string>money.zk.transfer-check</string>
  <key>CFBundlePackageType</key><string>FMWK</string>
  <key>MinimumOSVersion</key><string>$IPHONEOS_DEPLOYMENT_TARGET</string>
</dict>
</plist>
EOF
  frameworks+=(-framework "$fw")
done

mkdir -p "$OUT"
xcodebuild -create-xcframework "${frameworks[@]}" -output "$OUT/transfer_checkFFI.xcframework"
cp "$WORK/swift/transfer_check.swift" "$OUT/"
ls -l "$OUT"/transfer_checkFFI.xcframework/*/transfer_checkFFI.framework/transfer_checkFFI
