# zkMoney Wallet

Aztec-based privacy wallet — mobile (primary), web (archived), backend services, and smart contracts.

Aztec SDK: **v4.1.0-rc.4** | Testnet: `rpc.testnet.aztec-labs.com`

## Packages

```
packages/
  aztec-contracts/   — Noir contracts + TS SDK (@obsidion/sdk)
  front-core/        — Shared React hooks & services (@obsidion/front-core)
  backend/           — Express API services (fees, bridge-relayer, ens-gateway, email-registry)
  l1-bridge/         — Solidity L1 bridge (Forge)
  mobile/            — React Native + Expo mobile app (nested pnpm workspace)
  wallet-web/        — React web app (archived)
  pxe/               — Private Execution Environment server (fork)
```

## Quick Start

### Prerequisites

- Node.js >= 20.10.0
- pnpm 9.14.4
- Rust 1.89.0 (for mobile native modules)
- Xcode 26.4+ (for iOS builds)

### Install

```shell
pnpm i
```

### Local Sandbox

```shell
aztec start --local-network
```

Wait ~30s, then verify:

```shell
curl -s -X POST http://localhost:8080 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}'
```

### Build

```shell
pnpm build:backend         # Build backend services
pnpm build-contracts       # Compile all Noir contracts + codegen
pnpm build-contracts -c alpha_account  # Compile specific contract
```

### Test Contracts

```shell
cd packages/aztec-contracts
pnpm test                                          # All tests
pnpm test test/alpha_account/alpha_account.test.ts  # Specific test
pnpm test test/alpha_account/recovery.test.ts       # Recovery entrypoint
```

Requires a running sandbox on `localhost:8080`.

## Mobile App

The mobile app is the primary focus — a full PXE running on-device with native ZK proving.

### Setup (first time)

```shell
cd packages/mobile
pnpm setup                 # Full setup: deps + CRS + native modules + TS + pods (~15-25min)
```

### Build & Run

```shell
cd packages/mobile/wallet-mobile
pnpm build:all             # Build all TS packages (foundation → simulator → pxe → sdk → core)
pnpm start --reset-cache   # Start Metro dev server
npx expo run:ios --device  # Build + install via Expo CLI
```

For native module changes (Swift/Rust), rebuild in Xcode directly.

### Environment

Config is in `packages/mobile/wallet-mobile/.env`:

| Variable | Default | Description |
|---|---|---|
| `EXPO_PUBLIC_IS_TEST_ACCOUNT` | `true` | Use ECDSA K256 signing (no biometrics) |
| `EXPO_PUBLIC_ENS_GATEWAY_URL` | `http://localhost:5030` | Tag resolution server |
| `EXPO_PUBLIC_NETWORK` | `testnet` | Network: testnet, sandbox, mainnet |
| `EXPO_PUBLIC_USE_HARDCODED_ARTIFACT` | `true` | Bundle contract artifacts |
| `EXPO_PUBLIC_USE_LOCAL_ARTIFACT_FOR_TOKEN` | `true` | Use local token artifact |

Simulator vs device is auto-detected via `expo-device` (`Device.isDevice`).

### Architecture

- **Native ZK proving** via JSI (bb-rn.js, acvm_rn_js, noirc_abi_rn) — no WASM
- **SwiftUI screens** hosted via Expo Modules (NativeUI)
- **SQLite** for PXE key-value store (replaces LMDB)
- **iOS Keychain** for master secret key storage (SecureKeys)
- **Fee payment**: App Attest ZK sponsor (device) or simple SponsorFPC (simulator)

### Alpha Account Contract

Non-modular account contract with inline signature verification:

| Entrypoint | Description |
|---|---|
| `entrypoint` | Normal tx |
| `entrypoint_with_intent` | Tx with authwit |
| `entrypoint_setup` | First tx (initializes account) |
| `entrypoint_setup_with_intent` | First tx with authwit |
| `recover_account` | Self-service key recovery (initialized accounts) |
| `recover_account_setup` | Self-service key recovery + initialization |

Recovery proves master secret key knowledge via `ovsk`/`tsk` derivation — no signing key needed.

## Backend Services

```shell
cd packages/backend/ens-gateway && pnpm start      # Tag resolution + L1 stealth (localhost:5030)
cd packages/backend/fees && pnpm start              # Fee payment service
cd packages/backend/bridge-relayer && bun start     # L1 deposit sweeper
cd packages/backend/email-registry && pnpm start    # Email verification
```

## Testnet Deployment

```shell
cd packages/aztec-contracts
pnpm deploy:testnet --sponsoredFpcAddress <addr>
```

Deployed contracts: adminAccount, sponsorFPC, obsidionTokenBridge, USDC, obsidionAccount.
