#!/usr/bin/env bash
# App Clip spike (capy/app-clip-spike, AZT-276): builds one variant, unsigned, arm64 Release, and
# measures it. Run from packages/mobile on a Mac with Xcode, after `pnpm install`.
# usage: run.sh <variant>
#   app             the app as it is: no clip, page bundled, native prover
#   rn-a            React Native clip: wallet-engine, page bundled, native prover
#   rn-b            rn-a without the native prover (bb.js in the web view)
#   rn-c            React Native clip, page from a remote origin, no prover
#   rn-c-prover     rn-c with the native prover
#   native-bundled  SwiftUI clip, no React Native: wallet-engine sources, page bundled, no prover
#   native-remote   native-bundled with the page from a remote origin
# Inputs: PAGE_DIST, a built mobile-engine dist; PROVER_DIST, a built mobile-prover dist (with
# ZkmProverV6.xcframework and ZkmProverV6.json). Outputs go to OUT_DIR (default ~/capy-app-clip-spike).
set -euo pipefail
VARIANT=${1:?variant}
: "${PAGE_DIST:?PAGE_DIST names a built mobile-engine dist}"
: "${PROVER_DIST:?PROVER_DIST names a built mobile-prover dist}"
OUT_DIR=${OUT_DIR:-$HOME/capy-app-clip-spike}
DD=${DERIVED_DATA:-$OUT_DIR/DerivedData}
REMOTE_PAGE=${REMOTE_PAGE:-https://wallet.zk.money/engine/index.html}
cd "$(dirname "$0")/../.."
APP_ROOT=$(pwd)
mkdir -p "$OUT_DIR/results" "$OUT_DIR/logs"

clip=""; page=bundled; prover=yes
case "$VARIANT" in
  app) ;;
  rn-a) clip=rn ;;
  rn-b) clip=rn; prover=no ;;
  rn-c) clip=rn; page=remote; prover=no ;;
  rn-c-prover) clip=rn; page=remote ;;
  native-bundled) clip=native; prover=no ;;
  native-remote) clip=native; page=remote; prover=no ;;
  *) echo "Unknown variant $VARIANT" >&2; exit 1 ;;
esac

# The page: the whole dist, or for a remote page only the two files the native side reads from it.
rm -rf ../mobile-engine/dist && mkdir -p ../mobile-engine/dist
if [ "$page" = bundled ]; then
  cp -R "$PAGE_DIST"/. ../mobile-engine/dist/
else
  cp "$PAGE_DIST"/index.html "$PAGE_DIST"/passkey.json "$PAGE_DIST"/signing.json ../mobile-engine/dist/
fi
pnpm engine:sync
if [ "$page" = remote ]; then rm -f modules/wallet-engine/ios/engine-page/index.html; fi
rm -rf targets/clipnative/assets/engine-page
if [ "$clip" = native ]; then
  mkdir -p targets/clipnative/assets
  cp -R modules/wallet-engine/ios/engine-page targets/clipnative/assets/engine-page
fi

# The prover: linked when present in the module, as `pnpm prover:sync` leaves it.
rm -rf modules/wallet-engine/ios/ZkmProverV6.xcframework
if [ "$prover" = yes ]; then
  rm -rf ../mobile-prover/dist && mkdir -p ../mobile-prover/dist
  cp -R "$PROVER_DIST"/. ../mobile-prover/dist/
  pnpm prover:sync
fi

LOG="$OUT_DIR/logs/$VARIANT.log"
echo "== $VARIANT: clip=${clip:-none} page=$page prover=$prover commit=$(git rev-parse HEAD)" | tee "$LOG"
if [ -n "$clip" ]; then export CLIP=$clip; else unset CLIP; fi
EXPO_NO_GIT_STATUS=1 CI=1 pnpm exec expo prebuild --platform ios --clean >> "$LOG" 2>&1

remote_setting=""
[ "$page" = remote ] && remote_setting="ZKM_ENGINE_PAGE_URL=$REMOTE_PAGE"
# A product left from the last variant would keep files this one removed.
rm -rf "$DD/Build/Products/Release-iphoneos"
start=$(date +%s)
xcodebuild -workspace ios/zkmoney.xcworkspace -scheme zkmoney -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath "$DD" \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" $remote_setting build >> "$LOG" 2>&1 || {
  echo "xcodebuild failed for $VARIANT; see $LOG" >&2
  grep -E "error:|BUILD FAILED" "$LOG" | head -40 >&2
  exit 1
}
echo "built in $(( $(date +%s) - start ))s" | tee -a "$LOG"

PRODUCTS="$DD/Build/Products/Release-iphoneos"
"$APP_ROOT/scripts/clip-spike/measure.sh" "$VARIANT/app" "$PRODUCTS/zkmoney.app" "$OUT_DIR/results/$VARIANT.app.json" | tee -a "$LOG"
case "$clip" in
  rn) "$APP_ROOT/scripts/clip-spike/measure.sh" "$VARIANT/clip" "$PRODUCTS/clip.app" "$OUT_DIR/results/$VARIANT.clip.json" | tee -a "$LOG" ;;
  native) "$APP_ROOT/scripts/clip-spike/measure.sh" "$VARIANT/clip" "$PRODUCTS/clipnative.app" "$OUT_DIR/results/$VARIANT.clip.json" | tee -a "$LOG" ;;
esac
# Keep each variant's products for inspection.
rm -rf "$OUT_DIR/products/$VARIANT" && mkdir -p "$OUT_DIR/products/$VARIANT"
cp -R "$PRODUCTS"/*.app "$OUT_DIR/products/$VARIANT/"
