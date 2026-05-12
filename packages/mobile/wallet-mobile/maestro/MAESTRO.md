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

**Important:** Xcode SDK and simulator runtime versions must match. If Xcode auto-updates
(e.g. 26.3 → 26.4), builds will fail until the matching simulator runtime is downloaded.
To prevent this, disable automatic Xcode updates in System Settings > Software Update.

If it happens, fix with:

```bash
xcodebuild -downloadPlatform iOS    # downloads ~8.5 GB runtime
xcrun simctl create "iPhone 17" "com.apple.CoreSimulator.SimDeviceType.iPhone-17" \
  "com.apple.CoreSimulator.SimRuntime.iOS-26-4"
xcrun simctl boot "iPhone 17"
```

## Prerequisites

### 1. Install Maestro + Java 17

```bash
curl -Ls "https://get.maestro.mobile.dev" | bash
brew install openjdk@17
```

Add to `~/.zshrc` so `maestro` is always available:

```bash
echo 'export PATH="$HOME/.maestro/bin:/opt/homebrew/opt/openjdk@17/bin:$PATH"' >> ~/.zshrc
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

This swaps WebAuthn/passkey auth (which shows system biometric dialogs that Maestro can't interact
with) for ECDSA K256 signing with keys stored in plain AsyncStorage. Transactions work identically —
only the signing mechanism changes.

| Component        | Normal mode                         | Test mode                           |
| ---------------- | ----------------------------------- | ----------------------------------- |
| Wallet class     | `ObsidionWallet`                    | `ObsidionAlphaTestWallet`           |
| Auth service     | `MobileAlphaAuthService` (WebAuthn) | `TestAlphaAuthService` (ECDSA K256) |
| Contract         | `obsidionAccountAlpha`              | `obsidionAccountAlphaTest`          |
| Key storage      | iOS Keychain (SecureKeys JSI)       | Plain AsyncStorage (`TestModeAsyncStorageMasterKeyVault` for MSK at `test_msk_hex` + the existing `test_k256_private_key` for K256). No biometric gating at any layer. |
| Biometric prompt | Yes (blocks automation)             | Never — neither simulator nor physical device prompts in test mode. Maestro / on-device automation works without `#if targetEnvironment(simulator)` workarounds. |

### 4. Install the xcodebuild wrapper (if sccache is installed)

If you have sccache installed (`brew list sccache`), Xcode 26 auto-wraps clang with it, which
breaks CLI builds. Create a wrapper at `/usr/local/bin/xcodebuild`:

```bash
cat > /usr/local/bin/xcodebuild << 'WRAPPER'
#!/bin/bash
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

Not needed if sccache isn't installed.

## The Automated Loop

### Step 1: Edit code

Edit Swift files (in `modules/native-ui/ios/`) or TypeScript files (in `app/`, `src/`).

- **Swift changes** require a native rebuild (Step 2)
- **TypeScript-only changes** are picked up by Metro hot reload — skip to Step 3

### Step 2: Build from CLI

**Do NOT clean DerivedData on every build.** Be granular:

| Change type                                    | Build command                            | DerivedData clean? |
| ---------------------------------------------- | ---------------------------------------- | ------------------ |
| Swift file edits                               | `xcodebuild` (fastest, ~60-90s)          | No                 |
| New Swift files in existing module             | `xcodebuild` (incremental)               | No                 |
| TypeScript changes                             | Metro hot reload (instant, no build)     | No                 |
| New native module in `expo-module.config.json` | `npx expo run:ios` (needs full pipeline) | No                 |
| After `pod install` (new native deps)          | `npx expo run:ios`                       | Yes — clean first  |
| After Xcode version update                     | `pod install` + `npx expo run:ios`       | Yes — clean first  |

**For Swift-only iterations, use `xcodebuild` directly:**

```bash
cd packages/mobile/wallet-mobile
xcodebuild -workspace ios/walletmobile.xcworkspace -scheme walletmobile \
  -sdk iphonesimulator -destination "id=SIMULATOR_UUID" build
```

Then install + relaunch (required for Swift changes — the running app keeps the old binary):

```bash
kill -9 $(pgrep -f xyz.obsidion.mobile) 2>/dev/null
xcrun simctl install booted ~/Library/Developer/Xcode/DerivedData/walletmobile-*/Build/Products/Debug-iphonesimulator/zkMoney.app
xcrun simctl launch booted xyz.obsidion.mobile
```

Use `npx expo run:ios --device "iPhone 17"` only when you need the full pipeline (JS bundle,
pod install, app install).

If Metro isn't running: `pnpm start --reset-cache`

To clean DerivedData when needed: `rm -rf ~/Library/Developer/Xcode/DerivedData/walletmobile-*`

### Step 3: Take screenshots and review

**Screenshots are only useful if you actually review them critically.** Do NOT declare changes
"verified" after a quick glance.

```bash
maestro test maestro/actions/browse-all.yaml    # screenshots of all screens
```

Or for a quick single screenshot: `xcrun simctl io booted screenshot /tmp/current-state.png`

### Step 4: Review every element

After taking screenshots, review EACH element against this checklist:

- **Visibility** — is every element visible? Check all four edges for clipping.
- **Position** — correct relative to Figma? Respects safe areas?
- **Sizing** — correct dimensions? Text fits without truncation?
- **Styling** — colors, gradients, borders, fonts match Figma?
- **Functionality** — taps work? Navigation correct? Touch targets ≥ 44pt?
- **Compare to Figma** — side-by-side, check for missing/extra elements.

**Common pitfalls:**
- Elements invisible because they blend into the background
- Content clipped at edges (use VStack + `.background()`, not ZStack-as-root)
- `simctl install` doesn't kill the running app — must `kill -9` first

### Step 5: Iterate if needed

If any check fails, fix and repeat from Step 2.

## Maestro CLI Reference

| Command                       | Purpose                                            |
| ----------------------------- | -------------------------------------------------- |
| `maestro test <flow.yaml>`    | Run a flow file                                    |
| `maestro test -c <flow.yaml>` | Watch mode — re-runs on file save                  |
| `maestro studio`              | Interactive visual REPL + element inspector        |
| `maestro hierarchy`           | Print accessibility tree (useful for finding elements) |
| `maestro record <flow.yaml>`  | Record execution as video                          |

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
- tapOn: "Activity"                      # by visible text
- tapOn: { id: "send-button" }           # by testID
- tapOn: { point: "50%,50%" }            # by coordinates
- swipe: { start: "80%,20%", end: "20%,20%", duration: 400 }
- waitForAnimationToEnd
- extendedWaitUntil: { visible: "Home", timeout: 30000 }
- inputText: "10.00"
- takeScreenshot: /tmp/my-screenshot
- assertVisible: "No transactions yet"
- runFlow: { when: { visible: "Continue" }, commands: [{ tapOn: "Continue" }] }
```

Full reference: https://docs.maestro.dev/reference/commands-available

## Screen Recording (TODO)

For debugging transitions, animations, and scroll behavior:

```bash
maestro record maestro/navigate-all.yaml           # Maestro recording
xcrun simctl io booted recordVideo /tmp/recording.mp4   # simulator recording (Ctrl+C to stop)
```

## Flow Files

The `maestro/actions/` directory contains reusable single-purpose flows:

| File                      | Purpose                                                      | Assumes                          |
| ------------------------- | ------------------------------------------------------------ | -------------------------------- |
| `actions/onboarding.yaml` | Dev launcher → dev menu → intro pages → create account → home | Fresh install, Metro running     |
| `actions/faucet.yaml`     | Add Funds → Onchain deposit → wait for success → dismiss     | On home screen, account exists   |
| `actions/send-token.yaml` | New Payment → Maria → amount → confirm → send → home         | On home screen, has USDC balance |
| `actions/browse-all.yaml` | Screenshot every screen WITHOUT executing transactions       | On home screen, account exists   |

`maestro/navigate-all.yaml` chains: onboarding → faucet → browse-all.

**Key notes:**
- `browse-all.yaml` is the go-to for UI review (no side effects)
- `send-token.yaml` actually sends 10 USDC — only run when testing transactions
- SwiftUI buttons often need coordinate taps instead of text matching

## SwiftUI Patterns (ExpoView Hosting)

**Use VStack root with `.background()` — NOT ZStack-as-root.**

```swift
// CORRECT
var body: some View {
    VStack(spacing: 0) { headerView; Spacer(); content; Spacer(); buttons }
    .background(
        ZStack { Color(hex: "#070707"); Circle().fill(...).blur(...) }
        .ignoresSafeArea()
    )
}

// WRONG — causes clipping
var body: some View {
    ZStack { Color(...).ignoresSafeArea(); VStack { ... } }
}
```

Why: ZStack-as-root with `.ignoresSafeArea()` on children conflicts with the ExpoView's
`clipsToBounds`, clipping content at the edges.

## Working with Figma Designs

When implementing UI from Figma, **always fetch the full CSS/layout data for all layers** — not just
a screenshot. Use the `get_figma_data` MCP tool with the node ID to get exact colors, fonts,
padding, gradients, effects, and layout modes. This is critical for pixel-accurate implementation.

For image assets, use `download_figma_images` to export PNGs/SVGs directly into
`modules/native-ui/ios/Assets.xcassets/`.

## Liquid Glass (iOS 26+)

Liquid Glass effects (`LiquidGlassCircleModifier`, `LiquidGlassCapsuleModifier`) are only available
on iOS 26+. On older simulators, they fall back to subtle border + shadow. Always use an iOS 26+
simulator for accurate visual verification.

## Troubleshooting

### sccache / "unable to spawn process 'sccache clang'"

Install the xcodebuild wrapper (see Prerequisites section 4). This is only needed if sccache is
installed via Homebrew. The wrapper injects Apple's clang path to bypass sccache wrapping.

### Metro bundler not running

If the app shows "No development servers found":

```bash
pnpm start --reset-cache          # start Metro
xcrun simctl launch booted xyz.obsidion.mobile   # relaunch app
```

### Expo dev menu blocking UI

Handled automatically by `actions/onboarding.yaml`. For manual flows:

```yaml
- runFlow: { when: { visible: "Continue" }, commands: [{ tapOn: "Continue" }] }
- runFlow: { when: { visible: "Connected to" }, commands: [{ tapOn: { point: "88%,46%" } }] }
```

### Maestro can't find elements

SwiftUI views often don't expose text to the accessibility tree. Options:
- Target by visible text: `tapOn: "Activity"`
- Target by coordinates: `tapOn: { point: "50%,50%" }`
- Use `maestro hierarchy` to inspect what's available
- Add `.accessibilityIdentifier("my-id")` to SwiftUI views

### "SpringBoard quit unexpectedly" during proving

Memory pressure from ZK proving crashes the simulator. Close memory-heavy apps before running
proving flows. Use `actions/browse-all.yaml` for UI review (no proving). Build in Release mode
for lower memory usage: `npx expo run:ios --configuration Release --device "iPhone 17"`

### Build succeeds but app crashes on launch

- TS packages not built: run `pnpm build:all` from `wallet-mobile/`
- Missing polyfills: ensure `src/polyfills.ts` loads before anything else
- CRS files missing: add bn254.local and grumpkin.local to Xcode Build Phases > Copy Bundle Resources

App bundle ID: `xyz.obsidion.mobile`
