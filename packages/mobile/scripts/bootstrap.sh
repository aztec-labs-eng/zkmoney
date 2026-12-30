#!/usr/bin/env bash
# Builds the app for one network and installs a release build on the connected iPhone, or with
# --android on the connected Android phone.
# usage: bootstrap.sh <mode> [--prover] [--android]    <mode> is the page's Vite mode, such as dev
#        --prover also builds the native prover (about 4 minutes for iOS, 15 for Android)
#        --android signs with the key ZKM_RELEASE_STORE_FILE and ZKM_RELEASE_KEY_ALIAS name, and
#        asks for its password. Without them the build has the debug key, which cannot sign in.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
MODE=${1:?usage: bootstrap.sh <mode> [--prover] [--android]}
shift
PROVER=false
ANDROID=false
for arg in "$@"; do
  case "$arg" in
    --prover) PROVER=true ;;
    --android) ANDROID=true ;;
    *) echo "Unknown argument: $arg" >&2; exit 1 ;;
  esac
done

if [ ! -f "packages/mobile-engine/.env.$MODE" ] && [ ! -f "packages/mobile-engine/.env.$MODE.local" ]; then
  echo "No packages/mobile-engine/.env.$MODE.local. packages/mobile/README.md#sign-in-with-a-passkey lists its settings." >&2
  exit 1
fi
if [ -f packages/mobile-engine/.env.local ]; then
  echo "Warning: Vite also reads packages/mobile-engine/.env.local, such as a sandbox's settings, for this build." >&2
fi
# Asked first, so the build that follows needs nobody at the keyboard.
if $ANDROID; then
  # Gradle fails late and vaguely without these: prebuild deletes the local.properties that could
  # name the SDK, and macOS ships a java command that only says no Java is installed.
  if [ -z "${ANDROID_HOME:-}${ANDROID_SDK_ROOT:-}" ]; then
    echo "Set ANDROID_HOME to the Android SDK, such as \$HOME/Library/Android/sdk." >&2
    exit 1
  fi
  if [ -z "${JAVA_HOME:-}" ] && ! java -version >/dev/null 2>&1; then
    echo "Set JAVA_HOME to a JDK 17 or later, such as Android Studio's: /Applications/Android Studio.app/Contents/jbr/Contents/Home" >&2
    exit 1
  fi
  if [ -n "${ZKM_RELEASE_STORE_FILE:-}" ]; then
    while [ -z "${ZKM_RELEASE_STORE_PASSWORD:-}" ]; do
      printf 'Keystore password: '; read -rs ZKM_RELEASE_STORE_PASSWORD; echo
    done
    # The team's keys use the keystore's password for the key too.
    export ZKM_RELEASE_STORE_PASSWORD ZKM_RELEASE_KEY_PASSWORD=${ZKM_RELEASE_KEY_PASSWORD:-$ZKM_RELEASE_STORE_PASSWORD}
  else
    echo "Warning: no ZKM_RELEASE_STORE_FILE, so the build has the debug key and cannot sign in. packages/mobile/README.md#release-it-on-google-play names the key." >&2
  fi
fi

pnpm bootstrap build:mobile-engine-deps
pnpm --filter @obsidion/mobile-engine build --mode "$MODE"
# From the root: packages/mobile is its own pnpm workspace.
if $PROVER && $ANDROID; then pnpm --filter @obsidion/mobile-prover build:android v6
elif $PROVER; then pnpm --filter @obsidion/mobile-prover build:xcframework v6; fi
if $ANDROID; then packages/mobile/transfer-check/build-android.sh; else packages/mobile/transfer-check/build-ios.sh; fi

cd packages/mobile
pnpm install --frozen-lockfile
pnpm engine:sync
if $PROVER; then pnpm prover:sync; fi
if $ANDROID; then
  EXPO_NO_GIT_STATUS=1 pnpm exec expo prebuild --platform android --clean --no-install
  pnpm exec expo run:android --variant release --device --no-bundler
  exit
fi
# expo run:ios takes an existing ios/ as it is, so regenerate it from app.config.ts. This also installs the pods.
# Without EXPO_NO_GIT_STATUS, prebuild stops to ask about uncommitted changes in the checkout.
EXPO_NO_GIT_STATUS=1 pnpm exec expo prebuild --platform ios
pnpm exec expo run:ios --configuration Release --device
