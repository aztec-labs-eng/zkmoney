#!/usr/bin/env bash
# Wrap a built BBRN static lib into a per-generation DYNAMIC framework dylib
# exporting only the bb_* C ABI.
#
# Why dynamic: two full Barretenberg builds cannot statically link into one
# binary (32k global symbols, 27k weak — same-name/different-body ODR hazard),
# and static symbol-surgery is a no-go with the current toolchain (ld -r
# mangles the LTO-mixed Rust archive; no llvm-objcopy in Xcode). A final dylib
# link with -exported_symbols_list is fully supported: internals never cross
# the image boundary, and dyld two-level namespacing means BOTH generations'
# dylibs can export the same bb_* names — each client pod binds its own image.
#
# Usage: build-dynamic-framework.sh <generation> [<device-lib.a> <sim-lib.a>]
#   Default input:  native/Frameworks/BBRN.xcframework slices (run build.sh first)
#   Explicit input: per-slice static libs (e.g. cargo outputs for a second
#                   generation built from native/Rust-v5)
#   Output: native/Frameworks/BBRN_<gen>.xcframework (dynamic, per-slice dylib)
set -euo pipefail

GEN="${1:?usage: build-dynamic-framework.sh <generation e.g. v4> [device-lib sim-lib]}"
DEVICE_LIB="${2:-}"
SIM_LIB="${3:-}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"          # native/
SRC_XCFW="$DIR/Frameworks/BBRN.xcframework"
OUT_XCFW="$DIR/Frameworks/BBRN_${GEN}.xcframework"
MIN_IOS="15.1"

if [ -z "$DEVICE_LIB" ]; then
  [ -d "$SRC_XCFW" ] || { echo "❌ $SRC_XCFW not found — run build.sh first"; exit 1; }
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

build_slice() { # <slice-dir-name> <platform-flag> [<explicit-lib>]
  local SLICE="$1" PLATFORM="$2"
  local LIB="${3:-$SRC_XCFW/$SLICE/libBBRNLib.a}"
  [ -f "$LIB" ] || { echo "⏭  no $SLICE lib ($LIB), skipping"; return 0; }

  # Export exactly the C ABI — every bb_* the static lib defines.
  local ABI="$WORK/abi_$SLICE.txt"
  nm -gU "$LIB" | awk '{print $3}' | grep -E "^_bb_" | sort -u > "$ABI"
  local COUNT; COUNT=$(wc -l < "$ABI" | tr -d ' ')
  echo "📌 $SLICE: exporting $COUNT bb_* symbols"

  # v-suffixed aliases: also export bb_x_<gen> for every bb_x. The variant
  # hybrid TUs (bbrn_alias_<gen>.h) bind the suffixed names, which are unique
  # per framework — that's what lets both generations link into one binary.
  local ALIASES="$WORK/aliases_$SLICE.txt"
  awk -v g="_${GEN}" '{print $1 " " $1 g}' "$ABI" > "$ALIASES"
  awk -v g="_${GEN}" '{print $1 g}' "$ABI" >> "$ABI"

  local SDK_FLAGS
  if [ "$PLATFORM" = "simulator" ]; then
    SDK_FLAGS="-isysroot $(xcrun --sdk iphonesimulator --show-sdk-path) -mios-simulator-version-min=$MIN_IOS"
  else
    SDK_FLAGS="-isysroot $(xcrun --sdk iphoneos --show-sdk-path) -miphoneos-version-min=$MIN_IOS"
  fi

  mkdir -p "$WORK/$SLICE"
  # shellcheck disable=SC2086
  xcrun clang -dynamiclib -arch arm64 $SDK_FLAGS \
    -Wl,-all_load "$LIB" -exported_symbols_list "$ABI" -Wl,-alias_list,"$ALIASES" \
    -install_name "@rpath/BBRN_${GEN}.framework/BBRN_${GEN}" \
    -o "$WORK/$SLICE/BBRN_${GEN}" \
    -lc++ -framework Foundation
  echo "✅ $SLICE dylib: $(du -h "$WORK/$SLICE/BBRN_${GEN}" | cut -f1)"
}

build_slice "ios-arm64" "device" "$DEVICE_LIB"
build_slice "ios-simulator-arm64" "simulator" "$SIM_LIB"

# Assemble framework bundles per slice, then the xcframework.
FRAMEWORK_ARGS=()
for SLICE in ios-arm64 ios-simulator-arm64; do
  [ -f "$WORK/$SLICE/BBRN_${GEN}" ] || continue
  FW="$WORK/$SLICE/BBRN_${GEN}.framework"
  mkdir -p "$FW"
  cp "$WORK/$SLICE/BBRN_${GEN}" "$FW/"
  cat > "$FW/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>BBRN_${GEN}</string>
  <key>CFBundleIdentifier</key><string>network.obsidion.bbrn.${GEN}</string>
  <key>CFBundleName</key><string>BBRN_${GEN}</string>
  <key>CFBundlePackageType</key><string>FMWK</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>MinimumOSVersion</key><string>${MIN_IOS}</string>
</dict></plist>
PLIST
  FRAMEWORK_ARGS+=(-framework "$FW")
done

rm -rf "$OUT_XCFW"
xcodebuild -create-xcframework "${FRAMEWORK_ARGS[@]}" -output "$OUT_XCFW"
echo "🎉 $OUT_XCFW"
