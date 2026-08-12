---
title: "Quick Start: Building the zk.money Mobile Wallet"
---
# Quick Start Guide: Building zk.money Mobile Wallet

This guide will walk you through building the zk.money mobile wallet from scratch and running it on
your iPhone.

---

## Prerequisites

Before starting, ensure you have the following installed:

**Required:**

- **macOS** (Apple Silicon or Intel) _Intel Mac not tested_
- **Xcode 26.2+** ([required by Expo SDK 55](https://docs.expo.dev/versions/v55.0.0/#support-for-android-and-ios-versions); the app targets iOS 18.4)
- **Node.js >= 20.10.0** and **pnpm 9.14.4**
- **Rust 1.89.0** (for native modules and CRS download)
- **CocoaPods** (for iOS dependencies)
- **Apple Developer Account** (for physical device deployment)

**Installation Commands:**

```bash
# Install Rust (if not already installed)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source $HOME/.cargo/env
rustup install 1.89.0

*noir dep requires rust 1.89.0*

# Install CocoaPods (if not already installed)
sudo gem install cocoapods

# Verify installations
rustc --version  # Should be 1.89.0 or higher
xcodebuild -version  # Should be 26.2 or higher
node --version  # Should be 20.10.0+
pnpm --version  # Should be 9.14.4
```

**Newer Xcode note:** The Podfile applies the required `fmt` compatibility setting automatically
during `pod install`; do not edit files under `Pods/` manually.

---

## Build Steps

### Step 1: Clone Repository and Checkout Branch

```bash
cd ~/codes  # or your preferred directory
git clone https://github.com/aztec-labs-eng/obsidion-wallet.git
cd obsidion-wallet
git checkout next
```

---

### Step 2: Automated Setup (Recommended)

**⚡️ Quick Start:** Run the automated setup script that handles everything:

```bash
# From root of obsidion-wallet/
cd packages/mobile
pnpm setup
```

**What this does:**

1. Installs workspace dependencies (root + mobile)
2. Downloads CRS files (BN254 & Grumpkin)
3. Builds native modules (bb-rn.js, acvm_rn_js, noirc_abi_rn)
4. Builds TypeScript packages (all Aztec + Obsidion packages)
5. Installs CocoaPods dependencies

**⏱️ Expected time:**

- **First build:** 15-25 minutes total
- **Subsequent builds:** 5-10 minutes (with sccache)

**✅ After this completes, skip to Step 7 (Configure Xcode).**

---

<details>
<summary><b>Alternative: Manual Step-by-Step Setup</b> (click to expand - only if you don't want to use <code>pnpm setup</code>)</summary>

### Step 3: Install Dependencies (Root + Mobile Workspace)

The mobile wallet depends on shared packages (`@obsidion/core`, `@obsidion/contracts`,
`@obsidion/sdk`, `@obsidion/front-core`) from the root workspace. Install
dependencies for both workspaces:

```bash
# From root of obsidion-wallet/
pnpm install

# Install mobile workspace dependencies
cd packages/mobile
pnpm install
```

**⏱️ Expected time:** 1-2 minutes total

**Note:** The root workspace packages (`@obsidion/sdk` and `@obsidion/front-core`) will be built
automatically by `build:all` in Step 6, so no separate build step is needed here.

---

### Step 4: Download CRS Files

Cryptographic Reference Strings (CRS) must be bundled with the app to avoid network downloads at
runtime (~71 MB, saves 4.5 seconds on first launch).

```bash
# From packages/mobile/
cd scripts
./download-crs.sh
cd ..
```

**What this does:**

- Downloads BN254 CRS (~67 MB) and both Grumpkin CRS point sets (~4 MB each; v2 for the current bb, v1 for the frozen v4 generation)
- Saves them as `bn254.local`, `grumpkin.local` (v2) and `grumpkin-v1.local` in `wallet-mobile/ios/`

**⏱️ Expected time:** 1-2 minutes (depending on network)

---

### Step 5: Build Native Modules

Build all three JSI modules that expose native Rust cryptography to JavaScript:

```bash
# From packages/mobile/
pnpm build:native
```

**What this does:**

- Builds `bb-rn.js` (Barretenberg for iOS device + simulator)
- Builds `acvm_rn_js` (ACVM for iOS device + simulator)
- Builds `noirc_abi_rn` (Noir ABI for iOS device + simulator)

**⏱️ Expected time:**

- **First build:** 10-20 minutes (compiling Barretenberg + ACVM from scratch)
- **Subsequent builds:** 3-5 minutes (with sccache)

**What's happening:**

- Compiles Rust crates → XCFrameworks
- Creates static libraries for iOS Simulator (ARM64) and Device (ARM64)
- Output: `XCFrameworks/*.xcframework` in each package

**Note:** These are release builds (optimized). Debug builds are faster but larger.

---

### Step 6: Build TypeScript Packages

Now build all the TypeScript packages in the mobile workspace:

```bash
# From packages/mobile/
cd wallet-mobile
pnpm build:all
cd ../..
```

**What this does** (in order):

- Builds `@obsidion/proving-progress` (event-emitter package consumed by SDK + UI)
- Builds `bb-rn.js` JS facade (Barretenberg JSI bindings)
- Builds `@aztec/foundation` (mobile fork of crypto utilities)
- Builds the React-Native stack (`noirc_abi_rn`, `acvm_rn_js`, simulator, sqlite-store, prover)
- Builds root workspace `@obsidion/sdk` (chains transitively: `@obsidion/core` →
  `@obsidion/contracts` → vendored oxide L1 artifacts → `@obsidion/sdk`)
- Builds `@obsidion/front-core` (the front-core script in `wallet-mobile/package.json` is named
  `build:core` — note this is NOT the leaf `@obsidion/core` package)
- Builds `@obsidion/react-native-keys` (secure master-key storage)

**⏱️ Expected time:** 3-5 minutes

</details>

---

### Step 7: Configure Xcode and Add CRS Files

#### 7.1 Open Xcode Workspace

```bash
# From packages/mobile/wallet-mobile/ios/
open walletmobile.xcworkspace
```

#### 7.2 Add CRS Files to Xcode Project

The CRS files must be manually added to Xcode so they're bundled with the app:

1. In Xcode's left sidebar, **right-click** on the `walletmobile` project (top-level folder icon)

2. Select **"Add Files to walletmobile"**

3. Navigate to `packages/mobile/wallet-mobile/ios/`

4. Select all three files:
   - `bn254.local`
   - `grumpkin.local`
   - `grumpkin-v1.local`

5. **IMPORTANT**: In the file dialog:
   - ✅ **Check** "Add to targets: walletmobile"
   - ❌ **Uncheck** "Copy items if needed" (use reference, don't duplicate)

6. Click **"Add"**

7. Verify: The files should now appear in the Xcode project navigator under `walletmobile` (as blue
   file references)

#### 7.3 Select Your Device

- In Xcode's top toolbar, click the device selector (next to "walletmobile")
- Select your connected iPhone (must be running iOS 18.4+)
- If your device isn't listed, connect it via USB and trust your Mac

#### 7.4 Configure Signing & Capabilities

1. Select the **`walletmobile`** project in the left sidebar
2. Select the **`walletmobile`** target (not the Tests target)
3. Go to the **"Signing & Capabilities"** tab
4. Configure signing:
   - **Team:** Select your Apple Developer Team
   - **Bundle Identifier:** Verify it is `xyz.obsidion.mobile` (the Google OAuth client and app
     associations are configured for this identifier)
   - **Automatically manage signing:** ✅ Enabled

#### 7.5 Verify Deployment Target

1. Select the **`walletmobile`** target
2. Go to **"Build Settings"** tab
3. Search for "iOS Deployment Target"
4. Verify it's set to **iOS 18.4** (should already be configured)

#### 7.6 Choose Build Configuration (Debug vs Release)

**Debug mode** (default): Supports Metro hot reload — use this when iterating on TS/TSX code.
Requires running `pnpm start --reset-cache` (Step 9) for the JS bundle.

**Release mode**: JS bundle is pre-compiled into the app binary. No Metro needed, but no hot reload.
Proving is significantly faster (~3-5x) due to compiler optimizations.

To switch:

1. In Xcode's top toolbar, click the scheme selector → **"Edit Scheme..."**
2. Select **"Run"** → **"Info"** tab → **"Build Configuration"**
3. Change to **"Debug"** or **"Release"**

**Recommendation:** Use Debug during development, Release for testing proving performance or
demoing.

---

### Step 8: Build and Run on Device

#### Option A: Build from Xcode (Recommended for First Build)

1. In Xcode, select your device from the toolbar
2. Click **Product → Build** (⌘B) to verify everything compiles
3. Click **Product → Run** (⌘R) to install and launch on your device

**⏱️ First build:** 10-15 minutes (compiling React Native + dependencies)  
**⏱️ Subsequent builds:** 1-3 minutes (incremental)

#### Option B: Build from Command Line

```bash
# From packages/mobile/wallet-mobile/
npx expo run:ios --device
```

**Note:** This uses Expo CLI to build and install. Make sure your device is connected and unlocked.

---

### Step 9: Run JS (Only in Debug mode)

```shell
cd wallet-mobile && pnpm start --reset-cache
```

### Step 10: Verify Installation

Once the app launches on your device:

1. **Check for crashes:** App should open without errors
2. **Check logs:** In Xcode, open **View → Debug Area → Console** to see JS logs
3. **Test crypto:** The app will initialize PXE and test native proving on first launch

**Expected logs:**

```
✅ BBRN (Barretenberg) initialized
✅ ACVM initialized
✅ Noirc ABI initialized
✅ PXE started
```

---

## Troubleshooting

### Build Errors

**Error: "Library not loaded: @rpath/BBRN.framework"**

- **Fix:** Run `pnpm build:native` in `packages/mobile/` directory
- **Verify:** Check that `bb-rn.js/native/Frameworks/BBRN.xcframework` exists

**Error: "No such module 'bb_rn'"**

- **Fix:** Run `pod install` again from `wallet-mobile/ios/`
- **Verify:** Check that `Pods/` directory contains `bb-rn`, `acvm-rn`, `noirc-abi-rn`

**Error: "Undefined symbol: _acvm_rn_..."**

- **Fix:** Native modules built for wrong architecture
- **Solution:**
  ```bash
  cd packages/mobile
  pnpm build:native
  ```

**Error: "Code signing failed"**

- **Fix:** In Xcode, select your Apple Developer Team under "Signing & Capabilities"
- **Fix:** Verify the Bundle Identifier is `xyz.obsidion.mobile`

**Error: "CRS file not found"**

- **Fix:** Verify `bn254.local`, `grumpkin.local` and `grumpkin-v1.local` are added to Xcode project (Step 7.2)
- **Verify:** In Xcode, check "Build Phases → Copy Bundle Resources" includes all three files

### Runtime Errors

**App crashes on launch**

- Check Xcode console for native module errors
- Verify iOS deployment target is 18.4+
- Try clearing derived data: `rm -rf ~/Library/Developer/Xcode/DerivedData`

**PXE initialization fails**

- Check that all TypeScript packages built successfully: `pnpm build:all`
- Verify network access (PXE needs to connect to Aztec node)

**Slow proving (>30s per transaction)**

- Verify you built native modules in **release mode** (not debug)
- Verify Xcode scheme is set to **Release** (see Step 7.6)
- Check that native modules are actually being used (not falling back to WASM)

**Deposit/balance fails on a physical device with `Network request failed` or
`balanceOf returned no data ("0x")` pointing at `http://<DEV_MACHINE_IP>:8545`**

On a physical device the app reaches your Mac's services via
`EXPO_PUBLIC_DEV_MACHINE_IP` (your LAN IP). The ENS gateway and the Aztec node
bind all interfaces, but the local sandbox's **Anvil (L1 RPC, port 8545) binds
`127.0.0.1` only** — so the phone can't reach it over the LAN. (The owner deposit
flow is the first thing that makes the *device* call L1 directly, via viem
`eth_getCode` / `balanceOf`; everything else went through the gateway server-side.)

- **Don't** start a second standalone `anvil` to get LAN access — that's a
  separate, empty chain (no token/factory deployed, and not the chain the rollup
  uses). The device must reach the **sandbox's** Anvil. Symptom of two Anvils:
  `lsof -nP -iTCP:8545 -sTCP:LISTEN` shows both a `*:8545` and a `127.0.0.1:8545`
  listener; kill the `*:8545` one.
- Forward your LAN IP's `:8545` to the loopback Anvil (leave the sandbox running):

  ```bash
  brew install socat   # once
  # replace 10.0.0.x with your EXPO_PUBLIC_DEV_MACHINE_IP
  socat TCP-LISTEN:8545,bind=10.0.0.x,fork,reuseaddr TCP:127.0.0.1:8545 &
  ```

  Re-run it after a Mac/terminal restart (it survives an Anvil restart — it just
  forwards to whatever is on `127.0.0.1:8545`). Verify with:

  ```bash
  # should return the SAME block number as 127.0.0.1:8545
  curl -s -X POST http://10.0.0.x:8545 -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}'
  ```

  (On the iOS Simulator this is unnecessary — `localhost` reaches the Mac, so the
  sandbox Anvil is reachable as-is.)

---

## Development Workflow

After initial setup, your daily workflow is:

```bash
# 1. Pull latest changes
git pull origin next

# 2. Rebuild TypeScript if dependencies changed
cd packages/mobile/wallet-mobile
pnpm build:all

# 3. Reinstall pods if native modules changed
cd ios && pod install && cd ..

# 4. Run on device
npx expo run:ios --device

# OR open Xcode and press ⌘R
```

**Rebuilding native modules** (only needed if Rust code changes):

```bash
cd packages/mobile
pnpm build:native
```

---

## Summary

You should now have the zk.money mobile wallet running on your iPhone! The app runs a full Private
Execution Environment (PXE) on-device with native zero-knowledge proof generation.

For more details about the architecture, see [README.md](./README.md).

For questions or issues, reach out to the team.
