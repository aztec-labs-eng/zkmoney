# zkMoney Wallet

Aztec-based privacy wallet — mobile (primary), backend services, and smart contracts.

Aztec SDK: **v4.3.0-nightly.20260513** | Testnet: `rpc.testnet.aztec-labs.com`

## Packages

```
packages/
  core/              — Leaf shared types + constants (@obsidion/core; ./types and ./constants subpaths)
  contracts/         — Noir contracts + TS service layer (@obsidion/contracts)
  sdk/               — Wallet SDK on top of contracts (@obsidion/sdk)
  front-core/        — Shared React hooks & services (@obsidion/front-core)
  backend/           — Express API services
                       (address-registry, fees, bridge-relayer, ens-gateway, email-registry,
                        paylinkStorage, sender-discovery)
  l1-bridge/         — Solidity L1 bridge (Forge)
  proving-progress/  — Standalone proving-progress event emitter (consumed by SDK + mobile UI)
  mobile/            — React Native + Expo mobile app (nested pnpm workspace)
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
cd packages/sdk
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
pnpm build:all             # Build chain: bb-rn.js → foundation → pxe → @obsidion/sdk → @obsidion/front-core → react-native-keys
                           # (build:core here targets @obsidion/front-core, not the leaf @obsidion/core package)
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
cd packages/backend/address-registry && pnpm start   # Address registry (localhost:8082)
cd packages/backend/paylinkStorage && pnpm start     # Paylink storage (localhost:5020)
cd packages/backend/email-registry && pnpm start     # Email registry (localhost:5010)
cd packages/backend/fees && pnpm start               # Fee payment service (localhost:5040)
cd packages/backend/ens-gateway && pnpm start        # ENS CCIP-Read gateway + L2 tag resolver (localhost:5030)
cd packages/backend/bridge-relayer && pnpm start     # L1 deposit sweeper (localhost:3457)
cd packages/backend/sender-discovery && pnpm start   # Sender discovery (localhost:5050)
```

For local testnet wiring of all services together, see
`packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh`.

## Testnet Deployment

```shell
cd packages/backend
pnpm run:deploy:testnet --sponsoredFpcAddress <addr>
```

Deployed contracts: adminAccount, sponsorFPC, obsidionFPC, obsidionTokenBridge, USDC, emailRegistry,
identityRegistry, paylink* contracts, obsidionAccountAlpha. Addresses are committed to
`packages/backend/address-registry/deployed-contracts.json` and served by the local
address-registry on port 8082 (point services at `ADDRESS_REGISTRY_URL=http://localhost:8082`).
