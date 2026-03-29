# Automated UI Development with Claude + Maestro

This document explains how to use Claude Code + Maestro for fully automated mobile UI
development — no manual Xcode builds or screenshots needed. A dev (or their Claude agent)
can say "fix the gradient on the claim tag card" and the agent will edit Swift/TS code, rebuild
from CLI, take screenshots via Maestro, verify the fix, and iterate until it looks right.

## What is Maestro?

[Maestro](https://maestro.dev/) is a black-box mobile UI automation tool. It deploys a
Swift-based XCTest HTTP server onto the iOS simulator that exposes REST endpoints for tapping,
swiping, typing, and reading the accessibility tree. The CLI sends commands over HTTP — the
server translates them into native `XCUIApplication` touch events.

Key facts:
- **Framework-agnostic** — works with React Native, SwiftUI, UIKit, anything on-screen
- **No source access needed** — operates against the compiled `.app` bundle
- **Flows are YAML files** — declarative, easy for AI agents to write and run
- **Screenshots** — `takeScreenshot` saves PNGs that Claude can read and analyze
- **Free** — Apache 2.0 license, no limits for local testing

In this project, Maestro serves as **Claude's eyes and hands** for the simulator. Claude edits
code, triggers a CLI build, then uses Maestro to navigate the app and take screenshots to verify
changes — all without a human touching Xcode or the simulator.

## Prerequisites

### 1. Install Maestro + Java 17

```bash
curl -Ls "https://get.maestro.mobile.dev" | bash
brew install openjdk@17
```

After install, Maestro lives at `~/.maestro/bin`. Java 17 at `/opt/homebrew/opt/openjdk@17/bin`.
Both must be in PATH for Maestro commands:

```bash
export PATH="$HOME/.maestro/bin:/opt/homebrew/opt/openjdk@17/bin:$PATH"
```

### 2. Boot the iOS simulator

```bash
xcrun simctl boot "iPhone 17"    # or any available simulator
```

Find available simulators with `xcrun simctl list devices available`.

### 3. Set test account mode

In `wallet-mobile/src/config.ts`, ensure `IS_TEST_ACCOUNT` is `true`:

```typescript
export const IS_TEST_ACCOUNT = true
```

Or use the env var approach:

```typescript
export const IS_TEST_ACCOUNT = process.env.EXPO_PUBLIC_TEST_ACCOUNT === "true"
```

This swaps WebAuthn/passkey auth (which shows system biometric dialogs that Maestro can't
interact with) for ECDSA K256 signing with keys stored in plain AsyncStorage. Transactions
work identically — only the signing mechanism changes.

| Component | Normal mode | Test mode |
|---|---|---|
| Wallet class | `ObsidionWallet` | `ObsidionAlphaTestWallet` |
| Auth service | `MobileAlphaAuthService` (WebAuthn) | `TestAlphaAuthService` (ECDSA K256) |
| Contract | `obsidionAccountAlpha` | `obsidionAccountAlphaTest` |
| Key storage | iOS Keychain (SecureKeys JSI) | AsyncStorage (plain) |
| Biometric prompt | Yes (blocks automation) | No |

### 4. Install the xcodebuild wrapper (required for CLI builds)

Xcode 26 auto-wraps clang with sccache for compilation caching. This breaks CLI builds because
xcodebuild's child processes have a restricted PATH and can't find sccache. The fix is a
wrapper script that injects Apple's clang path directly.

Create `/usr/local/bin/xcodebuild`:

```bash
cat > /usr/local/bin/xcodebuild << 'WRAPPER'
#!/bin/bash
# Wrapper: inject CC/CXX to bypass Xcode 26 auto-sccache wrapping
APPLE_CLANG=/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang
APPLE_CLANGXX=/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang++

if echo "$@" | grep -q "build"; then
    exec /usr/bin/xcodebuild "$@" CC="$APPLE_CLANG" CXX="$APPLE_CLANGXX"
else
    exec /usr/bin/xcodebuild "$@"
fi
WRAPPER
chmod +x /usr/local/bin/xcodebuild
```

Verify: `which xcodebuild` should show `/usr/local/bin/xcodebuild`.

## The Automated Loop

This is the workflow Claude agents should follow. Each step is a CLI command — no Xcode GUI
or manual intervention needed.

### Step 1: Edit code

Edit Swift files (in `modules/native-ui/ios/`) or TypeScript files (in `app/`, `src/`).

- **Swift changes** require a native rebuild (Step 2)
- **TypeScript-only changes** are picked up by Metro hot reload — skip to Step 3

### Step 2: Build from CLI

```bash
cd packages/mobile/wallet-mobile
npx expo run:ios --device "iPhone 17"
```

This compiles native code + bundles JS + installs on the simulator. First clean build takes
~10 minutes. Incremental builds (Swift-only changes) take ~1-2 minutes.

If Metro isn't running, start it first:

```bash
pnpm start --reset-cache
```

### Step 3: Take screenshots with Maestro

Write a flow file (or use an inline temp file) and run it:

```yaml
# /tmp/verify-fix.yaml
appId: xyz.obsidion.mobile
---
- takeScreenshot: /tmp/screenshots/home
- tapOn: "Activity"
- waitForAnimationToEnd
- takeScreenshot: /tmp/screenshots/activity
```

```bash
export PATH="$HOME/.maestro/bin:/opt/homebrew/opt/openjdk@17/bin:$PATH"
maestro test /tmp/verify-fix.yaml
```

Claude can then read the screenshots to verify changes.

### Step 4: Verify and iterate

If the screenshots show the fix is correct, done. If not, go back to Step 1.

For quick simulator screenshots without Maestro (no interaction needed):

```bash
xcrun simctl io booted screenshot /tmp/current-state.png
```

## Maestro CLI Reference

| Command | Purpose |
|---|---|
| `maestro test <flow.yaml>` | Run a flow file |
| `maestro test -c <flow.yaml>` | Watch mode — re-runs on file save |
| `maestro studio` | Interactive visual REPL + element inspector |
| `maestro hierarchy` | Print current accessibility tree (useful for finding elements) |
| `maestro record <flow.yaml>` | Record execution as video |

## Writing Flow Files

Every flow file must start with a config section (appId), followed by `---`, then commands:

```yaml
appId: xyz.obsidion.mobile
---
- launchApp
- takeScreenshot: /tmp/screenshot
```

### Common commands

```yaml
# Tap by visible text
- tapOn: "Activity"
- tapOn: "Send"

# Tap by testID (preferred for RN components)
- tapOn:
    id: "send-button"

# Tap by screen coordinates (percentage)
- tapOn:
    point: "50%,50%"

# Swipe (for carousels, scroll views)
- swipe:
    start: "80%,20%"
    end: "20%,20%"
    duration: 400

# Wait for animation
- waitForAnimationToEnd

# Wait for element (useful after PXE init, proving)
- extendedWaitUntil:
    visible: "Home"
    timeout: 30000

# Type text
- inputText: "10.00"

# Screenshot
- takeScreenshot: /tmp/my-screenshot

# Assert
- assertVisible: "No transactions yet"
```

### Environment variables

```bash
maestro test -e AMOUNT=10 flow.yaml
```

```yaml
- inputText: ${AMOUNT}
- inputText: ${NAME || "default"}
```

### Conditional flows

```yaml
- runFlow:
    when:
      visible: "Continue"
    commands:
      - tapOn: "Continue"
```

Full reference: https://docs.maestro.dev/reference/commands-available

## Existing Flow Files

| File | Purpose |
|---|---|
| `maestro/screenshot-all.yaml` | Screenshots of home, activity, new payment, send amount |
| `maestro/check-card-swipe.yaml` | Verify card carousel swipe works |

## App Structure (for targeting elements)

The app uses SwiftUI native views exposed via Expo Modules. Key screens:

- **Home** (`NativeHomeView`) — card carousel (balance + claim tag), action buttons
- **Activity** (`NativeActivityView`) — search bar, filter pills, transaction list
- **New Payment** (`NativeNewPaymentView`) — contact list modal
- **Send** (`NativeSendFundsContactView`) — amount entry, confirm, proving progress
- **Onboarding** (`NativeOnboardingView`) — 7-step flow (shown when no account exists)

Tab bar has "Home" and "Activity" tabs. SwiftUI views are in
`modules/native-ui/ios/Screens/`.

## Troubleshooting

### sccache / "unable to spawn process 'sccache clang'"

**What happens:** `npx expo run:ios` fails with `error: unable to spawn process 'sccache clang'
(No such file or directory)` on C/C++ Pod targets (glog, fmt, Yoga, SocketRocket, etc.).
Swift compilation works fine.

**Why:** Xcode 26 introduced automatic compilation caching. When it detects `sccache` installed
on the system (via Homebrew at `/opt/homebrew/bin/sccache`), it auto-wraps every clang
invocation as `sccache clang <args>`. When building from CLI via `xcodebuild`, the spawned
compiler child processes inherit a **restricted PATH** that does NOT include
`/opt/homebrew/bin`. So the child process tries to run `sccache clang`, can't find `sccache`
in its PATH, and fails.

This does NOT happen when building from Xcode.app GUI because it sets up the full user
environment including Homebrew paths.

**Fix:** Install the xcodebuild wrapper script (see Prerequisites section above). The wrapper
intercepts all `xcodebuild build` calls and appends
`CC=/path/to/apple/clang CXX=/path/to/apple/clang++` as build setting overrides, which
bypasses the sccache wrapping entirely.

**What does NOT work:**
- Hiding/removing sccache binary — Xcode's build system caches the decision
- `defaults write com.apple.dt.Xcode IDECompilationCachingEnabled -bool NO` — not respected
  by CLI xcodebuild
- Setting CC in Podfile `post_install` — React Native's `react_native_post_install` runs a
  `[Ccache]` step that strips CC/CXX from build settings
- Symlinks at `/usr/local/bin/sccache` — child processes still can't find it
- `CC=clang` env override — resolves to Homebrew's `clang-16` which doesn't support Xcode
  flags like `-index-store-path`

### Homebrew clang vs Apple clang

If you see errors like `clang-16: error: unknown argument: '-index-store-path'`, it means
Homebrew's LLVM clang is being used instead of Apple's clang. They are different compilers:

- **Apple clang** (`/Applications/Xcode.app/.../usr/bin/clang`) — supports Xcode-specific
  flags like `-index-store-path`, `-ivfsstatcache`, module maps
- **Homebrew clang-16** (`/opt/homebrew/opt/llvm@16/bin/clang`) — standard LLVM, does NOT
  support Xcode flags

When overriding CC, always use the full Apple clang path:
```
/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang
```

You can find it dynamically with `xcrun -find clang`.

### Metro bundler not running

If the app launches but shows "No development servers found" (Expo dev client launcher
screen), Metro isn't running:

```bash
cd packages/mobile/wallet-mobile
pnpm start --reset-cache
```

Then relaunch the app:

```bash
xcrun simctl terminate booted xyz.obsidion.mobile
xcrun simctl launch booted xyz.obsidion.mobile
```

### Expo dev menu popup blocking UI

On first launch after install, Expo shows a dev tools popup. Dismiss it with Maestro:

```yaml
- tapOn: "Continue"
- waitForAnimationToEnd
```

Or dismiss by tapping the X button:

```yaml
- tapOn:
    point: "91%,25%"
```

### PXE initialization delay

The app initializes the Private Execution Environment on launch. This involves connecting to
the Aztec testnet node, loading protocol contracts, and initializing Barretenberg via JSI.
It typically takes 5-15 seconds. Wait for the home screen:

```yaml
- extendedWaitUntil:
    visible: "Discover"
    timeout: 30000
```

### Maestro can't find elements

Use `maestro hierarchy` to see what's in the accessibility tree. SwiftUI views exposed via
Expo Modules may not have standard accessibility labels. Options:
- Target by visible text: `- tapOn: "Activity"`
- Target by coordinates: `- tapOn: { point: "50%,50%" }`
- Add `testID` props to React Native components
- Add `.accessibilityIdentifier("my-id")` to SwiftUI views

### Maestro flow fails with "Config Section Required"

Flow files MUST be actual files, not stdin. Maestro doesn't support piped input. Write to a
temp file first:

```bash
# Wrong:
echo "appId: ..." | maestro test /dev/stdin

# Right:
cat > /tmp/flow.yaml << 'EOF'
appId: xyz.obsidion.mobile
---
- takeScreenshot: /tmp/screen
EOF
maestro test /tmp/flow.yaml
```

### Build succeeds but app crashes on launch

Check Metro logs for JS errors. Common causes:
- TS packages not built: run `pnpm build:all` from `wallet-mobile/`
- Missing polyfills: ensure `src/polyfills.ts` loads before anything else
- CRS files not in Xcode project: bn254.local and grumpkin.local must be in
  Build Phases > Copy Bundle Resources

### Simulator not found

```bash
# List available simulators
xcrun simctl list devices available | grep iPhone

# Boot a specific one
xcrun simctl boot "iPhone 17"

# Or by UUID
xcrun simctl boot 5E72C201-38C4-4FE8-9A55-5AD7B3F89EC3
```

## For Claude Agents

When a user asks you to work on mobile UI:

1. **Edit** the relevant Swift/TS files
2. **Build** with `npx expo run:ios --device "iPhone 17"` (or the target simulator)
3. **Screenshot** with Maestro flow files or `xcrun simctl io booted screenshot`
4. **Read** the screenshot to verify your changes
5. **Iterate** if needed

Key paths:
- SwiftUI screens: `modules/native-ui/ios/Screens/`
- SwiftUI shapes/helpers: `modules/native-ui/ios/Shapes/`, `ios/Helpers/`
- Native module bridge: `modules/native-ui/ios/Bridge/`
- RN integration: `app/(tabs)/index.tsx` (home), `app/(tabs)/activity.tsx`
- TS exports: `modules/native-ui/index.ts`

Maestro requires PATH setup before every call:
```bash
export PATH="$HOME/.maestro/bin:/opt/homebrew/opt/openjdk@17/bin:$PATH"
maestro test /path/to/flow.yaml
```

Simulator UUID for iPhone 17: `5E72C201-38C4-4FE8-9A55-5AD7B3F89EC3`
App bundle ID: `xyz.obsidion.mobile`
