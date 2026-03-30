# Automated UI Development with Claude + Maestro

This document explains how to use Claude Code + Maestro for fully automated mobile UI development —
no manual Xcode builds or screenshots needed. A dev (or their Claude agent) can say "fix the
gradient on the claim tag card" and the agent will edit Swift/TS code, rebuild from CLI, take
screenshots via Maestro, verify the fix, and iterate until it looks right.

## What is Maestro?

[Maestro](https://maestro.dev/) is a black-box mobile UI automation tool. It deploys a Swift-based
XCTest HTTP server onto the iOS simulator that exposes REST endpoints for tapping, swiping, typing,
and reading the accessibility tree. The CLI sends commands over HTTP — the server translates them
into native `XCUIApplication` touch events.

Key facts:

- **Framework-agnostic** — works with React Native, SwiftUI, UIKit, anything on-screen
- **No source access needed** — operates against the compiled `.app` bundle
- **Flows are YAML files** — declarative, easy for AI agents to write and run
- **Screenshots** — `takeScreenshot` saves PNGs that Claude can read and analyze
- **Free** — Apache 2.0 license, no limits for local testing

In this project, Maestro serves as **Claude's eyes and hands** for the simulator. Claude edits code,
triggers a CLI build, then uses Maestro to navigate the app and take screenshots to verify changes —
all without a human touching Xcode or the simulator.

## Tested Versions

| Tool          | Version       | Notes                                |
| ------------- | ------------- | ------------------------------------ |
| Xcode         | 26.4 (17E192) | Must match simulator runtime version |
| iOS Simulator | 26.4 (23E244) | Must match Xcode SDK version         |
| Maestro       | 2.3.0         | `~/.maestro/bin`                     |
| Java          | 17 (OpenJDK)  | Required by Maestro                  |
| Expo          | 54.0.33       | `npx expo run:ios` for builds        |
| React Native  | 0.81.5        | New Architecture + Fabric            |

**Important:** Xcode SDK and simulator runtime versions must match. If Xcode auto-updates (e.g. 26.3
→ 26.4), builds will fail with
`Unable to find a destination matching the provided destination specifier` until the matching
simulator runtime is downloaded:

```bash
xcodebuild -downloadPlatform iOS    # downloads ~8.5 GB runtime
```

After download, create a new simulator for the updated runtime:

```bash
xcrun simctl create "iPhone 17" "com.apple.CoreSimulator.SimDeviceType.iPhone-17" \
  "com.apple.CoreSimulator.SimRuntime.iOS-26-4"
xcrun simctl boot "iPhone 17"
```

To prevent surprise breakage, disable automatic Xcode updates in System Settings > Software Update >
Automatic Updates.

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

This swaps WebAuthn/passkey auth (which shows system biometric dialogs that Maestro can't interact
with) for ECDSA K256 signing with keys stored in plain AsyncStorage. Transactions work identically —
only the signing mechanism changes.

| Component        | Normal mode                         | Test mode                           |
| ---------------- | ----------------------------------- | ----------------------------------- |
| Wallet class     | `ObsidionWallet`                    | `ObsidionAlphaTestWallet`           |
| Auth service     | `MobileAlphaAuthService` (WebAuthn) | `TestAlphaAuthService` (ECDSA K256) |
| Contract         | `obsidionAccountAlpha`              | `obsidionAccountAlphaTest`          |
| Key storage      | iOS Keychain (SecureKeys JSI)       | AsyncStorage (plain)                |
| Biometric prompt | Yes (blocks automation)             | No                                  |

### 4. Install the xcodebuild wrapper (required for CLI builds)

Xcode 26 auto-wraps clang with sccache for compilation caching. This breaks CLI builds because
xcodebuild's child processes have a restricted PATH and can't find sccache. The fix is a wrapper
script that injects Apple's clang path directly.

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

This is the workflow Claude agents should follow. Each step is a CLI command — no Xcode GUI or
manual intervention needed.

### Step 1: Edit code

Edit Swift files (in `modules/native-ui/ios/`) or TypeScript files (in `app/`, `src/`).

- **Swift changes** require a native rebuild (Step 2)
- **TypeScript-only changes** are picked up by Metro hot reload — skip to Step 3

### Step 2: Build from CLI

```bash
cd packages/mobile/wallet-mobile
npx expo run:ios --device "iPhone 17"
```

This compiles native code + bundles JS + installs on the simulator. First clean build takes ~10
minutes. Incremental builds (Swift-only changes) take ~1-2 minutes.

**Do NOT clean DerivedData on every build.** Be granular:

| Change type                                    | Build command                            | DerivedData clean? |
| ---------------------------------------------- | ---------------------------------------- | ------------------ |
| Swift file edits                               | `xcodebuild` (fastest, ~30s-1min)        | No                 |
| New Swift files in existing module             | `xcodebuild` (incremental)               | No                 |
| TypeScript changes                             | Metro hot reload (instant, no build)     | No                 |
| New native module in `expo-module.config.json` | `npx expo run:ios` (needs full pipeline) | No                 |
| After `pod install` (new native deps)          | `npx expo run:ios`                       | Yes — clean first  |
| After Xcode version update                     | `pod install` + `npx expo run:ios`       | Yes — clean first  |
| Weird stale cache / linker errors              | Debug first, clean as last resort        | Maybe              |

**For Swift-only iterations, use `xcodebuild` directly** — it skips expo's pod install checks, JS
bundling, and other overhead. Much faster for the edit → build → screenshot loop:

```bash
cd packages/mobile/wallet-mobile
xcodebuild -workspace ios/walletmobile.xcworkspace -scheme walletmobile \
  -sdk iphonesimulator -destination "id=$(xcrun simctl list devices booted -j | python3 -c 'import sys,json; print(json.loads(sys.stdin.read())["devices"][list(json.loads(sys.stdin.read())["devices"].keys())[0]][0]["udid"])' 2>/dev/null || echo 'booted')" \
  build 2>&1 | tail -1
```

Or simpler, if you know the simulator UUID:

```bash
xcodebuild -workspace ios/walletmobile.xcworkspace -scheme walletmobile \
  -sdk iphonesimulator -destination "id=SIMULATOR_UUID" build
```

Use `npx expo run:ios` only when you need the full pipeline (JS bundle, pod install, app install on
simulator).

To clean DerivedData when needed:

```bash
rm -rf ~/Library/Developer/Xcode/DerivedData/walletmobile-*
```

If Metro isn't running, start it first:

```bash
pnpm start --reset-cache
```

### Step 3: Take screenshots and review

**Screenshots are only useful if you actually review them critically.** Do NOT declare changes
"verified" after a quick glance. Every screenshot must be reviewed against a checklist before moving
on.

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

### Step 4: Review every element

After taking screenshots, review EACH element that was added or changed against this checklist. Do
not skip items. If any check fails, fix it before declaring success.

**Visibility**

- Is every element that should be on screen actually visible?
- Are buttons, text, icons, and images all rendering (not invisible, zero-sized, or hidden)?
- Check ALL four edges — is anything cut off on left, right, top, or bottom?

**Position and layout**

- Is each element at the correct position relative to the Figma design?
- Are centered elements actually centered? Are left-aligned elements at the left edge?
- Does the layout respect safe areas (status bar, dynamic island, home indicator)?
- Is spacing between elements consistent with the design spec?

**Sizing**

- Are elements the correct dimensions? Buttons not too narrow/wide?
- Are images and icons the right size (check Figma frame dimensions)?
- Does text fit without truncation?

**Styling**

- Are colors correct (compare hex values with Figma)?
- Are gradients rendering in the right direction with correct stops?
- Are borders, shadows, and opacity values matching the design?
- Are fonts the correct weight, size, and family?

**Functionality**

- Do tappable elements respond to taps? (Use Maestro to tap and screenshot the result)
- Does navigation work — back buttons, transitions, modal dismiss?
- Are touch targets large enough (minimum 44x44pt)?

**Compare to Figma**

- Open the Figma design side-by-side with the screenshot
- Check for missing elements the design has but the screenshot doesn't
- Check for extra elements the screenshot has but the design doesn't

**Common pitfalls to watch for**

- Buttons/elements invisible because they blend into the background (test with a bright color if
  unsure)
- Content clipped at screen edges due to safe area or hosting view bounds
- Using ZStack-as-root instead of VStack with `.background()` for gradient backgrounds (ZStack
  causes clipping issues in ExpoView hosting — see SwiftUI Patterns below)
- `simctl install` doesn't kill the running app — must `kill -9 <PID>` first or the old binary keeps
  running

### Step 5: Iterate if needed

If any review check fails, fix the issue and repeat from Step 2. Only proceed when all checks pass.

For quick simulator screenshots without Maestro (no interaction needed):

```bash
xcrun simctl io booted screenshot /tmp/current-state.png
```

## Maestro CLI Reference

| Command                       | Purpose                                                        |
| ----------------------------- | -------------------------------------------------------------- |
| `maestro test <flow.yaml>`    | Run a flow file                                                |
| `maestro test -c <flow.yaml>` | Watch mode — re-runs on file save                              |
| `maestro studio`              | Interactive visual REPL + element inspector                    |
| `maestro hierarchy`           | Print current accessibility tree (useful for finding elements) |
| `maestro record <flow.yaml>`  | Record execution as video                                      |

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

## Screen Recording (TODO)

Screenshots are sufficient for verifying static UI, but screen recording is needed for debugging
transitions, animations, and scroll behavior. Maestro supports recording:

```bash
maestro record maestro/navigate-all.yaml    # saves .mp4 of the full flow
```

The simulator also supports direct recording:

```bash
xcrun simctl io booted recordVideo /tmp/recording.mp4    # Ctrl+C to stop
```

TODO: integrate screen recording into the verification loop for animation-heavy changes (e.g. modal
transitions, card carousel swipe, proving progress animations).

## Flow Files

The `maestro/actions/` directory contains reusable single-purpose flows. Each can be run
independently or composed together. `navigate-all.yaml` chains them all.

**Action flows** (in `maestro/actions/`):

| File                      | Purpose                                                               | Assumes                          |
| ------------------------- | --------------------------------------------------------------------- | -------------------------------- |
| `actions/onboarding.yaml` | Dev launcher → dev menu → intro pages → login → create account → home | Fresh install, Metro running     |
| `actions/faucet.yaml`     | Add Funds → Onchain deposit → wait for success → dismiss              | On home screen, account exists   |
| `actions/send-token.yaml` | New Payment → Maria → amount → confirm → send → home                  | On home screen, has USDC balance |
| `actions/browse-all.yaml` | Screenshot every screen WITHOUT executing transactions                | On home screen, account exists   |

**Composite flows:**

| File                          | Purpose                                                    |
| ----------------------------- | ---------------------------------------------------------- |
| `maestro/navigate-all.yaml`   | Chains: onboarding → faucet → browse-all                   |
| `maestro/screenshot-all.yaml` | Quick screenshots of main screens (assumes account exists) |

**Key notes for action flows:**

- `browse-all.yaml` is the go-to for UI review — it visits every screen and takes screenshots
  without side effects (no transactions, no state changes)
- `send-token.yaml` actually sends 10 USDC — only run when you want to test the full transaction
  flow
- For combined flows, create a new yaml that chains `runFlow: actions/xxx.yaml`
- SwiftUI buttons (like "Confirm Send") often need coordinate taps instead of text matching — see
  the send-token action for the pattern

## App Structure (for targeting elements)

The app uses SwiftUI native views exposed via Expo Modules. Key screens:

- **Home** (`NativeHomeView`) — card carousel (balance + claim tag), action buttons
- **Activity** (`NativeActivityView`) — search bar, filter pills, transaction list
- **New Payment** (`NativeNewPaymentView`) — contact list modal
- **Contact Payment History** (`NativeContactPaymentHistoryView`) — per-contact chat-like history,
  Request/Send buttons
- **Send** (`NativeSendFundsContactView`) — amount entry, confirm, proving progress
- **Onboarding** (`NativeOnboardingView`) — 7-step flow (shown when no account exists)

Tab bar has "Home" and "Activity" tabs. SwiftUI views are in `modules/native-ui/ios/Screens/`.

## SwiftUI Patterns (ExpoView Hosting)

These patterns are specific to SwiftUI views hosted inside Expo Module ExpoViews. Getting them wrong
causes hard-to-debug layout/clipping issues.

**Use VStack root with `.background()` for gradient backgrounds — NOT ZStack-as-root.**

```swift
// CORRECT — content respects ExpoView bounds, background extends to edges
var body: some View {
    VStack(spacing: 0) {
        headerView
        Spacer()
        contentView
        Spacer()
        bottomButtons
    }
    .background(
        ZStack {
            Color(hex: "#070707")
            Circle().fill(...).blur(...).offset(...)
        }
        .ignoresSafeArea()
    )
}

// WRONG — causes content clipping at edges, buttons cut off, elements hidden
var body: some View {
    ZStack {
        Color(hex: "#070707").ignoresSafeArea()
        Circle()...ignoresSafeArea()
        VStack { ... }  // content inside ZStack gets clipped
    }
}
```

Why: When a UIHostingController is embedded in an ExpoView, the hosting view's bounds match the
ExpoView's frame. A ZStack-as-root with `.ignoresSafeArea()` on children creates a conflict where
some layers extend beyond the frame while the content VStack gets clipped by the hosting view's
`clipsToBounds`. Using `.background()` keeps content within bounds while allowing only the
background to extend.

**After `simctl install`, force-kill the running app before relaunch.** `simctl install` replaces
the app bundle on disk but the running process keeps the old binary in memory. Always kill the
process before relaunching:

```bash
kill -9 $(pgrep -f xyz.obsidion.mobile) 2>/dev/null
xcrun simctl launch booted xyz.obsidion.mobile
```

## Working with Figma Designs

When implementing UI from Figma, **always fetch the full CSS/layout data for all layers** — not just
a screenshot. Use the `get_figma_data` MCP tool with the node ID to get:

- Exact colors (hex, rgba, gradients)
- Font families, weights, sizes, line heights, letter spacing
- Padding, margins, gaps, border radius
- Layout mode (row/column), alignment, sizing (fixed/fill/hug)
- Effects (shadows, blurs, opacity)
- Gradient definitions (linear, radial, stops)

Example: `get_figma_data(fileKey, nodeId)` returns all nested children with their styles resolved in
`globalVars`. This is critical for pixel-accurate implementation — never eyeball values from
screenshots.

For image assets (icons, illustrations), use `download_figma_images` to export PNGs/SVGs from Figma
nodes directly into `modules/native-ui/ios/Assets.xcassets/`.

## Liquid Glass (iOS 26+)

The app uses Apple's Liquid Glass material effects for buttons, tab bars, and search bars via custom
SwiftUI modifiers (`LiquidGlassCircleModifier`, `LiquidGlassCapsuleModifier`).

**Liquid Glass is only available on iOS 26+ (iPhone 17 simulator and above).** On older simulators
(iOS 18.x and below), the liquid glass modifiers fall back to a subtle border + shadow style. The UI
will look noticeably different — no translucent glass effect, no depth.

For accurate visual verification of the production UI, **always use an iOS 26+ simulator**. If you
must test on an older runtime, be aware that glass effects will render as plain dark backgrounds
with faint borders.

## Troubleshooting

### Xcode updated — "Unable to find a destination matching the provided destination specifier"

**What happens:** Builds fail immediately with no eligible simulator destinations after an Xcode
update (e.g. 26.3 → 26.4).

**Why:** Xcode's SDK version must match the simulator runtime. After an Xcode update, the new SDK
(e.g. 26.4) won't build for simulators running an older runtime (e.g. 26.2). Xcode auto-updates can
trigger this silently between sessions.

**Fix:**

```bash
# 1. Download the matching simulator runtime (~8.5 GB)
xcodebuild -downloadPlatform iOS

# 2. Create a new simulator on the new runtime
xcrun simctl create "iPhone 17" "com.apple.CoreSimulator.SimDeviceType.iPhone-17" \
  "com.apple.CoreSimulator.SimRuntime.iOS-26-4"

# 3. Boot it
xcrun simctl boot "iPhone 17"

# 4. Verify
xcrun simctl list devices booted
```

**Prevention:** Disable automatic Xcode updates in System Settings > Software Update.

### sccache / "unable to spawn process 'sccache clang'"

**What happens:** `npx expo run:ios` fails with
`error: unable to spawn process 'sccache clang' (No such file or directory)` on C/C++ Pod targets
(glog, fmt, Yoga, SocketRocket, etc.). Swift compilation works fine.

**Why:** Xcode 26 introduced automatic compilation caching. When it detects `sccache` installed on
the system (via Homebrew at `/opt/homebrew/bin/sccache`), it auto-wraps every clang invocation as
`sccache clang <args>`. When building from CLI via `xcodebuild`, the spawned compiler child
processes inherit a **restricted PATH** that does NOT include `/opt/homebrew/bin`. So the child
process tries to run `sccache clang`, can't find `sccache` in its PATH, and fails.

This does NOT happen when building from Xcode.app GUI because it sets up the full user environment
including Homebrew paths.

**Fix:** Install the xcodebuild wrapper script (see Prerequisites section above). The wrapper
intercepts all `xcodebuild build` calls and appends
`CC=/path/to/apple/clang CXX=/path/to/apple/clang++` as build setting overrides, which bypasses the
sccache wrapping entirely.

**What does NOT work:**

- Hiding/removing sccache binary — Xcode's build system caches the decision
- `defaults write com.apple.dt.Xcode IDECompilationCachingEnabled -bool NO` — not respected by CLI
  xcodebuild
- Setting CC in Podfile `post_install` — React Native's `react_native_post_install` runs a
  `[Ccache]` step that strips CC/CXX from build settings
- Symlinks at `/usr/local/bin/sccache` — child processes still can't find it
- `CC=clang` env override — resolves to Homebrew's `clang-16` which doesn't support Xcode flags like
  `-index-store-path`

### Homebrew clang vs Apple clang

If you see errors like `clang-16: error: unknown argument: '-index-store-path'`, it means Homebrew's
LLVM clang is being used instead of Apple's clang. They are different compilers:

- **Apple clang** (`/Applications/Xcode.app/.../usr/bin/clang`) — supports Xcode-specific flags like
  `-index-store-path`, `-ivfsstatcache`, module maps
- **Homebrew clang-16** (`/opt/homebrew/opt/llvm@16/bin/clang`) — standard LLVM, does NOT support
  Xcode flags

When overriding CC, always use the full Apple clang path:

```
/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang
```

You can find it dynamically with `xcrun -find clang`.

### Metro bundler not running

If the app launches but shows "No development servers found" (Expo dev client launcher screen),
Metro isn't running:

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

The app initializes the Private Execution Environment on launch. This involves connecting to the
Aztec testnet node, loading protocol contracts, and initializing Barretenberg via JSI. It typically
takes 5-15 seconds. Wait for the home screen:

```yaml
- extendedWaitUntil:
    visible: "Discover"
    timeout: 30000
```

### Maestro can't find elements

Use `maestro hierarchy` to see what's in the accessibility tree. SwiftUI views exposed via Expo
Modules may not have standard accessibility labels. Options:

- Target by visible text: `- tapOn: "Activity"`
- Target by coordinates: `- tapOn: { point: "50%,50%" }`
- Add `testID` props to React Native components
- Add `.accessibilityIdentifier("my-id")` to SwiftUI views

### Maestro flow fails with "Config Section Required"

Flow files MUST be actual files, not stdin. Maestro doesn't support piped input. Write to a temp
file first:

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
- CRS files not in Xcode project: bn254.local and grumpkin.local must be in Build Phases > Copy
  Bundle Resources

### "SpringBoard quit unexpectedly" / app crash during proving

**What happens:** The app crashes during ZK proving (faucet or send transactions), and macOS shows
"SpringBoard quit unexpectedly." The simulator returns to the iOS home screen.

**Why:** ZK proving (Barretenberg via JSI) is memory-intensive. The simulator shares the host Mac's
RAM — there's no configurable memory limit for simulators. When the Mac is under memory pressure
(Xcode, Chrome, other apps), the OS kills simulator processes first. This doesn't happen every time
— it depends on what else is running on the Mac.

**Workarounds:**

- Close memory-heavy apps (Chrome, Slack, Docker) before running proving flows
- Build in Release mode for faster proving with lower peak memory:
  `npx expo run:ios --configuration Release --device "iPhone 17"`
- Use `actions/browse-all.yaml` for UI review (stops before Confirm Send, no proving)
- Test on a physical device for reliable proving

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

Simulator UUID for iPhone 17 (iOS 26.4): `5F8E3C0C-8659-4D43-8409-9709104BCB8B` App bundle ID:
`xyz.obsidion.mobile`

For the full navigation reference (dev menu handling, onboarding, all screens), see
`maestro/navigate-all.yaml`.
