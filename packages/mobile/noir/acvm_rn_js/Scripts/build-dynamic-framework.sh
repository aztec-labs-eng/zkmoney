#!/usr/bin/env bash
# Wrap a built ACVMRN static lib into a per-generation DYNAMIC framework dylib
# exporting only the acvm_* C ABI. Adapted from bb-rn.js/native/Scripts/
# build-dynamic-framework.sh — see it for the full "why dynamic" rationale.
#
# Short version: two full noir/acvm builds (v4 rev 1d9727a6, v5 rev c57152f9)
# cannot statically co-link into one binary — same acvm/acir Rust symbols,
# different bodies (ODR hazard). A final dylib link with -exported_symbols_list
# + dyld two-level namespacing lets both generations export the same acvm_*
# names; each client pod binds its own image.
#
# Usage: build-dynamic-framework.sh <generation> [<device-lib.a> <sim-lib.a>]
#   Default input:  XCFrameworks/ACVMRN.xcframework slices (run the static build first)
#   Explicit input: per-slice static libs (cargo outputs for native/rust-v5)
#   Output: XCFrameworks/ACVMRN_<gen>.xcframework (dynamic, per-slice dylib)
set -euo pipefail

FRAME="ACVMRN"                 # framework/base name
LIBNAME="libacvmrn.a"         # static lib produced by the crate
ABI_PREFIX="_acvm_"           # nm symbol prefix of the exported C ABI
BUNDLE_ID_BASE="network.obsidion.acvmrn"

GEN="${1:?usage: build-dynamic-framework.sh <generation e.g. v4> [device-lib sim-lib]}"
DEVICE_LIB="${2:-}"
SIM_LIB="${3:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"        # module root (has XCFrameworks/)
SRC_XCFW="$ROOT/XCFrameworks/$FRAME.xcframework"
OUT_XCFW="$ROOT/XCFrameworks/${FRAME}_${GEN}.xcframework"
MIN_IOS="15.1"

# NB: this module's static XCFramework names its simulator slice
# "ios-arm64-simulator" (bb uses "ios-simulator-arm64"). Slice dir names below
# match THIS module's layout.
DEVICE_SLICE="ios-arm64"
SIM_SLICE="ios-arm64-simulator"

if [ -z "$DEVICE_LIB" ]; then
  [ -d "$SRC_XCFW" ] || { echo "❌ $SRC_XCFW not found — run the static build first"; exit 1; }
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

build_slice() { # <slice-dir-name> <platform-flag> [<explicit-lib>]
  local SLICE="$1" PLATFORM="$2"
  local LIB="${3:-$SRC_XCFW/$SLICE/$LIBNAME}"
  [ -f "$LIB" ] || { echo "⏭  no $SLICE lib ($LIB), skipping"; return 0; }

  local ABI="$WORK/abi_$SLICE.txt"
  nm -gU "$LIB" | awk '{print $3}' | grep -E "^${ABI_PREFIX}" | sort -u > "$ABI"
  local COUNT; COUNT=$(wc -l < "$ABI" | tr -d ' ')
  echo "📌 $SLICE: exporting $COUNT ${ABI_PREFIX}* symbols"

  # v-suffixed aliases: also export <sym>_<gen>. The generation pod TUs bind the
  # suffixed names (via the alias headers) — pods compile as static libs into ONE
  # app image, so unsuffixed names would all resolve to whichever framework links
  # first, silently crossing the generations.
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
    -install_name "@rpath/${FRAME}_${GEN}.framework/${FRAME}_${GEN}" \
    -o "$WORK/$SLICE/${FRAME}_${GEN}" \
    -lc++ -framework Foundation
  echo "✅ $SLICE dylib: $(du -h "$WORK/$SLICE/${FRAME}_${GEN}" | cut -f1)"
}

build_slice "$DEVICE_SLICE" "device" "$DEVICE_LIB"
build_slice "$SIM_SLICE" "simulator" "$SIM_LIB"

FRAMEWORK_ARGS=()
for SLICE in "$DEVICE_SLICE" "$SIM_SLICE"; do
  [ -f "$WORK/$SLICE/${FRAME}_${GEN}" ] || continue
  FW="$WORK/$SLICE/${FRAME}_${GEN}.framework"
  mkdir -p "$FW"
  cp "$WORK/$SLICE/${FRAME}_${GEN}" "$FW/"
  cat > "$FW/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>${FRAME}_${GEN}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID_BASE}.${GEN}</string>
  <key>CFBundleName</key><string>${FRAME}_${GEN}</string>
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
