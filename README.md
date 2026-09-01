# zk.money Wallet

Aztec-based privacy wallet. Mobile-first (full PXE on-device with native ZK proving), backed by a
small fleet of Express services and oxide-provided L1 contracts.

- **Aztec SDK:** `v5.2.0` — the tag `vendor/oxide` pins, mirrored exactly (§5.5)
- **Default network:** testnet (`v4.testnet.rpc.aztec-labs.com`)
- **Repo layout:** strict layered monorepo, six on-tree layers
  (`core → contracts → sdk → front-core → wallet-mobile`) plus backend services. The former
  `l1-bridge` package is retired; deployed L1 contracts come from oxide manifests.
- **This doc reflects branch `next`.** Cross-impl parity vectors and the selector-parity gates
  referenced in some commits live on `mitch/match-oxide-interface` and are not yet on `next`.

---

### What the product is

A privacy-preserving wallet that lets a user:

1. Hold ERC-20 value as **private notes on Aztec L2** (DAI, EURC, etc.).
2. **Deposit from L1** by sending tokens to a counterfactual SIPA address resolved for the
   recipient; oxide's relayer sweeps and the wallet lazy-claims on L2 (§2.4, §3.4.4). The user needs
   neither L1 gas nor L1 secrets.
3. **Withdraw to L1** through the same portal.
4. **Send to humans, not addresses** — via human-readable tags (`alice.zk.money`) or email.
   Recipients claim via a zkJWT proof, or directly from the link itself.
5. **Pay L2 fees without holding L2 gas** — via a campaign FPC (ClaimFPC, the web wallet's rail),
   a simple sponsor FPC, or the Obsidion FPC, which sponsors transactions in exchange for an App
   Attest-verified device approval (signed by the backend) or a zkPassport-cert-chain recursive
   proof. The Obsidion FPC is excluded from the current default build and omitted from newly
   generated profiles, which takes both mobile rails with it (§2.2.2).
6. **Recover from a lost passkey** using the master secret key stored in iCloud Keychain.

The wallet is "mobile-first": packaging treats the iOS app as the primary runtime. Backend services
exist only to perform tasks that are either impossible from-device (L1 sweeping, tag DNS, email JWK
rotation) or expensive (CCIP-Read stealth address generation, fee-payer rate limiting).

### What it is not

- **Not a custodian.** No backend has user signing keys. Every backend can refuse or delay service;
  none can move funds.
- **Not a chain.** Aztec is the rollup. This repo wraps it.
- **Not Android.** iOS only today (18.4+, ARM64). The 18.4 floor exists because the wallet derives
  its MSK from WebAuthn PRF: PRF is absent below iOS 18 and its output can diverge on 18.0-18.3, so
  affected devices must not be able to install the app. A runtime gate
  (`wallet-mobile/src/platform/passkey/prfOsFloor.ts`) enforces the same floor before any passkey
  create/recover as a backstop.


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

Simulator vs device is auto-detected via `expo-device` (`Device.isDevice`).

### Architecture

- **Native ZK proving** via JSI (bb-rn.js, acvm_rn_js, noirc_abi_rn) — no WASM
- **SwiftUI screens** hosted via Expo Modules (NativeUI)
- **SQLite** for PXE key-value store (replaces LMDB)
- **iOS Keychain** for master secret key storage (SecureKeys)
- **Fee payment**: App Attest ZK sponsor (device) or simple SponsorFPC (simulator). Both route
  through ObsidionFPC's address, which deployments cut from this tree omit — so neither is
  currently available; see [Fee sponsorship](./docs/fees/fpc.md#1-obsidionfpc-mobile-app-attest-sponsorship)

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
cd packages/backend/config-service && pnpm start     # Config profiles + sandbox oxide manifest (localhost:8083)
cd packages/backend/oidc-jwk-cron && pnpm start      # OidcKeyRegistry JWK sync cron (no port)
```

For local testnet wiring of all services together, see
`packages/mobile/wallet-mobile/scripts/start-servers-testnet.sh`.

## Testnet Deployment

```shell
cd packages/backend
pnpm run:deploy:testnet
```

The run always covers the whole contract graph: sponsorFPC, passwordFPC,
oidcKeyRegistry, claimFpc, and the canonical PublicChecks publication. The deploy emits its
manifest-slice envelope, from which the config profiles are built (point services at
`CONFIG_PROFILE_URL=http://localhost:8083/profiles/<id>.json`).
