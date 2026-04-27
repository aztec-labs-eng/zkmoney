# Obsidion Wallet

Aztec-based privacy wallet monorepo — web, mobile, backend, and smart contracts. Aztec SDK version:
v4.1.0-rc.4

## Tech Stack

| Layer                | Tech                      | Version         |
| -------------------- | ------------------------- | --------------- |
| Package Manager      | pnpm                      | 9.14.4          |
| Node.js              | required                  | >= 20.10.0      |
| TypeScript           | strict, ES2022            | 5.7.3           |
| Frontend (archived)  | React + Vite + Tailwind   | 19.1.0 / 6.0.11 |
| Backend              | Express.js                | 4.21.2          |
| Mobile               | React Native + Expo       | 0.81.5 / 54.0.33 |
| L2 Contracts         | Noir (Aztec)              | —               |
| L1 Contracts         | Solidity (Foundry/Forge)  | —               |
| Testing              | Vitest (most), Jest (pxe) | —               |
| iOS minimum          | iOS 15.1                  | Xcode 15+       |
| Rust (mobile native) | required for JSI modules  | 1.89.0          |

## Commands

### Root

```shell
pnpm i                     # Install all dependencies
pnpm build                 # Build wallet-web + backend
pnpm build:wallet-web      # Build frontend only
pnpm build:backend         # Build backend only
pnpm bump                  # Update Aztec SDK versions + rebuild contracts
pnpm build-contracts       # Compile Noir contracts and Generate TS artifacts
```

### Mobile (primary focus)

```shell
cd packages/mobile
pnpm setup                 # Full automated setup (deps + CRS + native + TS + pods) ~15-25min first run
pnpm build:native          # Build JSI modules (bb-rn.js, acvm_rn_js, noirc_abi_rn) ~10-20min first
pnpm build:crs             # Download BN254 + Grumpkin CRS files (~71MB)
pnpm build:pods            # Install CocoaPods

cd wallet-mobile
pnpm build:all             # Build all TS packages (foundation → simulator → pxe → sdk → core)
pnpm start --reset-cache   # Start Metro dev server (Debug mode only)
pnpm ios                   # Run on iOS device
npx expo run:ios --device  # Alternative: build + install via Expo CLI
```

### Per-package

```shell
cd packages/aztec-contracts && pnpm build      # Build (rm -rf dist && tsc -b) — use this instead of raw tsc
cd packages/aztec-contracts && pnpm test       # Contract tests (Vitest)
cd packages/l1-bridge && pnpm test             # Forge tests (Solidity)
cd packages/l1-bridge && pnpm test:ts          # Bridge TS tests (Vitest)
cd packages/front-core && pnpm test            # Core lib tests (Vitest)
cd packages/backend && pnpm test               # Backend tests (Vitest)
```

> **NOTE**: Always use `pnpm build` (not raw `tsc` or `npx tsc`) to typecheck and build packages.
> Each package's build script handles cleanup and uses the correct tsc configuration.
>
> **TYPECHECK RULE**: Run `pnpm build` from `packages/backend` if you modified more than 3 files
> across backend server services. This typechecks the full chain (contracts → l1-bridge → sdk → backend).

### Backend services

Always use `pnpm` (not `npm`) for all package operations in this project.

```shell
cd packages/backend/paylinkStorage && pnpm start   # Paylink storage (localhost:5020)
cd packages/backend/email-registry                  # Email registry service
cd packages/backend/fees                            # Fee payment service
cd packages/backend/bridge-relayer                  # L1 deposit sweeper (Bun runtime)
cd packages/backend/auto-shielder                   # Auto-shielding service (Bun runtime)
cd packages/backend/sender-discovery && pnpm start  # Sender discovery (localhost:5050)
```

### Sandbox

```shell
aztec start --local-network
```

\*typically it takes 30-45 seconds until it becomes available.

Check if the sandbox is running:

```shell
curl -s -X POST http://localhost:8080 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}'
```

A JSON response with `l1ContractAddresses` confirms it's up.

## Monorepo Structure

```
packages/
  core/              — Leaf shared types + constants (./types and ./constants subpaths, no root export). Zero workspace deps; @aztec/* via peerDependencies. Imported by every other package; the lever that decouples backend typecheck from contract artifact builds.
  contracts/         — Noir contracts + TS service layer (published as @obsidion/contracts). Re-exports types/constants from @obsidion/core for backward compatibility.
  sdk/               — Wallet SDK on top of contracts (published as @obsidion/sdk). Re-exports from contracts (and therefore core) for backward compatibility.
  front-core/        — Shared front-end library (published as @obsidion/front-core)
  backend/           — Express API server
    fees/            — Fee payment contract service
    bridge-relayer/  — L1 deposit sweeper (Bun runtime)
    sender-discovery/ — Note discovery hint service (App Attest + Ed25519)
    email-registry/  — Email verification (Mailgun)
    address-registry/ — Contract deployer registry
    paylinkStorage/  — Paylink storage (Zod validation)
    ens-gateway/     — ENS CCIP-Read gateway + L2 tag resolver
  pxe/               — Private Execution Environment server
  l1-bridge/         — Solidity L1 bridge + TS utils (Forge)
  mobile/            — React Native app (NESTED monorepo, see below)
  paylink-web/       — Paylink claim web app
  web-bench/         — Web benchmarking tool

scripts/
  build_contracts.sh    — Compile Noir contracts (supports -contract/-exclude filters)
  codegen.sh            — Generate TS from compiled contracts
  update_versions.sh    — Update Aztec SDK versions across repo
  transform-artifact.js — Convert codegen output to injectable artifact format

docs/
  bridge/            — L1->L2 token bridge architecture (CEX-style, EIP-7702)
  paylink/           — Payment link specs (email/zkPassport/twitter flavors)
  state-migration/   — State migration proposals + Obsidion Portal design
```

## Mobile Architecture (packages/mobile/)

> **For mobile UI development**, read `packages/mobile/wallet-mobile/maestro/MAESTRO.md` first.
> It covers the full automated build → screenshot → review workflow, SwiftUI patterns for
> ExpoView hosting, Figma integration, troubleshooting, and reusable Maestro action flows.

The mobile app is a **separate nested pnpm workspace** with its own lock file. It runs a full PXE
on-device with native ZK proving.

### Core challenge: WASM elimination

Aztec relies on WASM (bb.js, acvm, noirc_abi) which doesn't work in React Native. Solution: replace
WASM with **native Rust via JSI** (zero-copy, no serialization overhead).

### Mobile workspace structure

```
packages/mobile/
  aztec/                          # Aztec package forks
    bb-rn.js/                     # Replaces @aztec/bb.js (JSI -> Rust -> C++ Barretenberg)
    foundation/                   # Fork of @aztec/foundation (40+ crypto subpath exports)
    pxe/                          # Fork of @aztec/pxe (accepts injectable prover/store)

  noir/                           # Noir native JSI modules
    acvm_rn_js/                   # Replaces @aztec/noir-acvm_js (WASM -> Rust JSI)
    noirc_abi_rn/                 # Replaces @aztec/noir-noirc_abi (WASM -> Rust JSI)

  obsidion/                       # Standalone + wrapper packages
    aztec-react-native-prover/    # Implements PrivateKernelProver interface
    aztec-react-native-simulator/ # ACVMRNSimulator for circuit simulation
    aztec-sqlite-store/           # Implements AztecAsyncKVStore via op-sqlite (replaces LMDB)
    react-native-keys/            # Secure master key storage via JSI
    front-core-mobile/            # Wrapper: re-exports @obsidion/front-core with mobile @aztec deps
    aztec-contracts-mobile/       # Wrapper: re-exports @obsidion/sdk with mobile @aztec deps

  wallet-mobile/                  # The React Native Expo app
    app/                          # Expo Router pages (tabs: home, activity)
    modules/native-ui/            # SwiftUI native screens via Expo Modules
      ios/Bridge/                  # Module + ExpoView wrappers
      ios/Screens/                 # SwiftUI ContentViews, grouped by feature section
                                   # (Home, Activity, Profile, Onboarding, Payments,
                                   #  Deposits, Withdrawals, Settings, Wallets)
      ios/Components/              # Shared SwiftUI widgets, grouped by kind
                                   # (Rows, NavBars, Modal, Numpad, Transactions,
                                   #  Effects, Buttons); TabBar lives under NavBars/
      ios/Theme/                   # AppTheme, fonts, typography, button styles
      ios/Shapes/                  # Icon shapes
      ios/Assets.xcassets/         # Image assets
      index.ts                    # TS exports for all native views
      expo-module.config.json     # Module registration
    maestro/                      # Maestro E2E automation (see MAESTRO.md)
    src/                          # Hooks, backend adapters, config, polyfills
    ios/                          # Xcode project + CRS files

  docs/                           # 10 detailed docs (QUICK_START, METRO_AND_POLYFILLS, BBJS, etc.)
  scripts/download-crs.sh         # Downloads CRS via Rust binary
```

### How PXE initialization works

```typescript
// wallet-mobile/App.tsx
const simulator = new ACVMRNSimulator()
const prover = new BBRNPrivateKernelProver(simulator)
const store = await createStore("pxe_data", config, logger)
await initializePXE(prover, store, simulator)
```

### SwiftUI native UI architecture

The UI uses **SwiftUI screens hosted via Expo Modules**, not React Native components. Each screen
follows this pattern:

1. **Module** (`ios/Bridge/Native[Name]Module.swift`) — defines props + events
2. **ExpoView** (`ios/Bridge/Native[Name]ExpoView.swift`) — ViewModel + UIHostingController
3. **ContentView** (`ios/Screens/[Section]/[Name]/[Name]ContentView.swift`) — SwiftUI view.
   Sections with a single screen (Home, Activity, Profile, Withdrawals) collapse the
   inner folder, so the ContentView lives directly at `ios/Screens/[Section]/`.
4. **TS export** (`index.ts`) — `requireNativeViewManager` + TypeScript interface

Screens are layered with `StyleSheet.absoluteFill` in the tab pages (`app/(tabs)/index.tsx`),
toggled via `visible` prop + `pointerEvents`. Navigation state is managed in React, rendering in
SwiftUI.

**Payment flow:** Home → New Payment (modal) → Contact Payment History (chat bubbles) → Send
Amount → Confirm Send → Proving → Success → Home

**Test account mode:** `IS_TEST_ACCOUNT = true` in `src/config.ts` swaps WebAuthn for ECDSA K256
signing, enabling Maestro automation without biometric prompts.

### Why packages are forked vs standalone

| Package        | Fork? | Reason                                   |
| -------------- | ----- | ---------------------------------------- |
| foundation     | Yes   | Not injectable, sync/async mismatch      |
| bb.js          | Yes   | Uses WASM, not injectable                |
| pxe            | Yes   | Sync/async, import/export changes        |
| simulator      | Yes   | Not injectable                           |
| prover         | No    | Implements PrivateKernelProver interface |
| kv-store       | No    | Implements AztecAsyncKVStore interface   |
| noir-acvm_js   | Yes   | Uses WASM                                |
| noir-noirc_abi | Yes   | Uses WASM                                |

### pnpm.overrides (in mobile/package.json)

Forces all `@aztec/*` imports to resolve to mobile forks at install time. Also overrides
`@obsidion/front-core` and `@obsidion/sdk` to mobile wrapper packages.

### Metro config key points

- Aliases: react/react-native pinned to single instances, @obsidion packages -> mobile wrappers
- Polyfills: assert, buffer, process, path, tty, os
- Mocks: fs, net, crypto, util, child_process, async_hooks, module
- blockList: excludes backend/, example-app/, wallet-web/ and dist/node_modules of shared packages
- Package exports: enabled with conditions ["react-native", "browser", "require"]
- Symlinks: enabled (required for pnpm)

### iOS build notes

- Platform: iOS 15.1+ (ARM64 device + simulator)
- Android: not yet implemented
- C++20 required (React Native New Architecture + Fabric)
- CRS files (bn254.local, grumpkin.local) must be manually added to Xcode project
- Use Release mode for proving performance; Debug mode for hot reload
- Native module builds output XCFrameworks
- New Expo Modules must be registered in `modules/native-ui/expo-module.config.json`

### Path aliases (wallet-mobile/tsconfig.json)

- `@/*` -> `./src/*`
- `@/assets/*` -> `./assets/*`
- `@/components/*` -> `./src/components/*`
- `@/utils/*` -> `./src/utils/*`
- `@/constants/*` -> `./src/constants/*`

## Code Style

- **Prettier**: double quotes, no semicolons, trailing commas (all), 2-space indent, 100 char width,
  LF line endings
- **TypeScript**: strict mode, ES2022 target, ESNext modules, bundler resolution
- React and React-DOM pinned to 19.1.0 via pnpm overrides

## Key Concepts

- **Aztec PXE** — Private Execution Environment. Runs on-device (mobile) or as server (web). Handles
  private tx execution and proving.
- **WebAuthn / Passkeys** — Used for secure key storage and authentication. Set
  `VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE=true` in dev to skip popups.
- **ZkPassport** — Privacy and identity verification features.
- **Viem** — Ethereum interaction via custom Aztec fork (`@aztec/viem`).
- **JSI** — React Native's JavaScript Interface for zero-copy native calls. All crypto runs through
  JSI on mobile.
- **CRS** — Cryptographic Reference Strings (BN254 + Grumpkin). Bundled with iOS app to avoid
  runtime download.
- **Injectable artifacts** — Noir contract artifacts transformed to be parameter-based (not
  hardcoded JSON imports).

## Computer-Use MCP (iOS Simulator)

Before using computer-use MCP to interact with the iOS simulator, **read
`packages/mobile/wallet-mobile/COMPUTER_USE_GUIDE.md`**. It covers build commands, app navigation
map, all user flows, computer-use gotchas, and backend service requirements.

Key points:
- **Faucet first** — without Add Funds, all send operations fail
- **Google/Apple Sign-In don't work on simulator** — use Skip or direct paylink claim
- **`type` tool doesn't work** with iOS simulator text fields — use on-screen keyboard taps or
  clipboard paste instead
- **Dismiss keyboard** before navigating — stuck keyboards block the tab bar
- **Multi-monitor** — Simulator may be on any display, use `switch_display` to find it
- **Maestro preferred** over computer-use for automated UI testing (no focus stealing)

## Troubleshooting (mobile)

- **"Library not loaded: @rpath/BBRN.framework"** — Run `pnpm build:native` in packages/mobile/
- **"No such module 'bb_rn'"** — Run `pod install` from wallet-mobile/ios/
- **"CRS file not found"** — Add bn254.local and grumpkin.local to Xcode project (Build Phases ->
  Copy Bundle Resources)
- **Slow proving (>30s)** — Verify Release mode in Xcode scheme and native modules built in release
- **PXE init fails** — Rebuild TS packages: `pnpm build:all` from wallet-mobile/
