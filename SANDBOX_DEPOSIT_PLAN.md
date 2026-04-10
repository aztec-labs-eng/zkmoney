# Plan: L1→L2 Deposit Flow — Sandbox Support + SDK Split

Two PRs: **PR1** splits `@obsidion/sdk` into `@obsidion/contracts` + `@obsidion/sdk`. **PR2** makes the deposit flow work on sandbox. Both are documented here.

---

## Context

The deposit flow (stealth address → L1 ERC20 transfer → SweepPoller → bridge-relayer → L2 claim) was built targeting Sepolia testnet. The mobile client hardcodes Sepolia, `start-servers-sandbox.sh` doesn't start bridge-relayer, and `deploy.ts` doesn't deploy L1 contracts. On sandbox, WalletConnect is skipped — user copies stealth address and funds via `cast send` on local Anvil. The relayer auto-sweeps.

---

# PR1: Split `@obsidion/sdk` → `@obsidion/contracts` + `@obsidion/sdk`

## Motivation

Allow `l1-bridge`, `ens-gateway`, and `bridge-relayer` to import ContractService without pulling in the full SDK or creating circular deps. Currently `@obsidion/sdk` depends on `@obsidion/l1-bridge`, so `l1-bridge` can't import back from SDK.

## Current `packages/sdk/` structure

```
packages/sdk/
├── package.json            # name: @obsidion/sdk
├── tsconfig.json           # compiles src/ → dist/
├── vite.config.ts          # vitest config
├── contracts/              # Noir smart contract sources (~20 contracts + 12 libs)
│   ├── account/            # Main account contract
│   ├── account_modules/    # Auth modules (webauthn, ecdsa, dev, recovery)
│   ├── alpha/              # Alpha account (legacy)
│   ├── deposit/            # Deposit contract
│   ├── email_registry/     # Email registry
│   ├── fee_paying/         # FPC, ObsidionFPC, SponsorFPC
│   ├── identity_registry/  # Identity registry
│   ├── libs/               # Shared Noir libs (authwit, jwt, parser, paylink_note, etc.)
│   ├── obsidion_token/     # Token contract
│   ├── paylink/            # Paylink contracts (direct, email, twitter, zkp)
│   ├── token_bridge/       # Token bridge contract
│   └── wonderland_token/   # Standard token
├── circuits/               # Noir circuits
│   └── app_attest_chain/   # App attestation chain circuit
├── scripts/                # ~27 files: fixture generators, sync scripts, utility tests
├── test/                   # ~56 test files organized by feature
│   ├── account/            # Account tests
│   ├── authenticators/     # Auth module tests
│   ├── contractService/    # ContractService tests (sandbox & testnet)
│   ├── email/              # Email registry tests
│   ├── paylink/            # Paylink tests (direct, email, twitter, zkp)
│   ├── token/              # Token & bridge tests
│   ├── recovery/           # Recovery tests
│   ├── utils/              # Test helpers (JWT, profiler, txInspector)
│   └── fixtures/           # Test fixtures (certs, zkPassport)
├── benchmark/              # Performance reports (paylink variants)
├── docs/                   # Architecture docs (account, security analysis)
└── src/
    ├── index.ts            # Barrel: artifacts, email, feePaymentMethod, identity, obsidion, services, twitter, utils
    ├── test.ts             # Exports ObsidionWalletTest
    ├── artifacts/          # ~35 generated TS bindings + target/ with ~33 compiled JSON artifacts
    ├── services/
    │   ├── contractService/  # ContractService (6 files)
    │   ├── ServiceBase.ts    # Base class for all services
    │   ├── modules/          # Auth & recovery service modules (6 files)
    │   ├── TokenService.ts
    │   ├── TokenBridgeService.ts
    │   ├── PaylinkService.ts + paylink/ (8 files)
    │   ├── EmailRegistryService.ts
    │   ├── IdentityRegistryService.ts
    │   └── ClientFeeService.ts
    ├── obsidion/             # Wallet implementations (~35 files)
    ├── feePaymentMethod/     # FPC implementations (15 files)
    ├── email/                # Email utilities (5 files)
    ├── identity/             # ZK passport helpers (3 files)
    ├── twitter/              # Twitter attestation (3 files)
    └── utils/                # Shared utilities (8 files)
```

## What goes where

### `@obsidion/contracts` (new package)

**Lean package: artifacts + ContractService + contract sources + build tooling**

#### TypeScript source (→ `src/`)

| Source | Contents | Notes |
|--------|----------|-------|
| `src/artifacts/` | ~35 TS artifact bindings + `target/` with ~33 compiled JSON | Entire directory moves as-is |
| `src/services/contractService/` | ContractService.ts, types.ts, constants.ts, utils.ts, storage.ts, index.ts | 6 files, self-contained |
| `src/utils/constants.ts` | `ADDRESS_REGISTRY_URL`, `ARTIFACT_REGISTRY_URL` | Only 2 exports needed by ContractService. Either: (a) copy just these 2 constants to a new file in contracts pkg, or (b) move constants.ts and have SDK re-import from contracts. Prefer (a) to keep contracts lean — SDK keeps the full constants.ts with its other exports (`L1_CHAIN_ID`, `L1_RPC_URL`, `CAPSULE_SLOT`, etc.) |

**ContractService internal imports (verified):**
- `../../utils/constants.js` → `ADDRESS_REGISTRY_URL`, `ARTIFACT_REGISTRY_URL` only
- `../../artifacts/target/*.json` → hardcoded artifact JSON imports in `utils.ts` (17 artifacts)
- All other imports are from `@aztec/*` packages or local `./types`, `./constants`, `./storage`

#### Noir sources

| Directory | Contents | Notes |
|-----------|----------|-------|
| `contracts/` | All ~20 Noir contracts + 12 libs | Moves entirely. These compile into `src/artifacts/target/` |
| `circuits/` | `app_attest_chain/` Noir circuit | Moves with contracts |

#### Build tooling

| File/Dir | Contents | Notes |
|----------|----------|-------|
| Root `scripts/build_contracts.sh` | Compiles Noir contracts via `nargo compile` | Stays at repo root, but target path updates if contracts dir moves |
| Root `scripts/codegen.sh` | Runs `aztec codegen` on compiled artifacts → generates TS in `src/artifacts/` | Same — path refs update |
| Root `scripts/transform-artifact.js` | Transforms codegen output to injectable format | Same |
| `scripts/generate-*.mjs` | Fixture generators (app-attest, attestation, cert-chain, malformed-jwt) | Move with contracts — they generate test fixtures for Noir |
| `scripts/sync-*.mjs` | Sync fixtures to Noir contract sources | Move with contracts |

#### Tests

| Directory | Notes |
|-----------|-------|
| `test/contractService/` | ContractService tests (sandbox, testnet variants) → moves to contracts |
| `test/fixtures/` | Cert chain, zkPassport fixtures → moves to contracts (used by Noir tests) |

#### Config & docs

| File | Notes |
|------|-------|
| `benchmark/` | Paylink benchmarks — stays in SDK (paylink services stay in SDK) |
| `docs/` | `account.md`, `alpha_account.md`, `private-state-security-analysis.md`, `sdk-backend-refactor-plan.md` — stays in SDK. Add a `docs/contracts.md` in contracts pkg if needed |

#### New `package.json` for `@obsidion/contracts`

```jsonc
{
  "name": "@obsidion/contracts",
  "version": "1.0.0",
  "type": "module",
  "exports": {
    ".": "./dist/index.js"
    // no ./test or ./backend exports needed
  },
  "scripts": {
    "build": "rm -rf dist && tsc -b",
    "test": "vitest run"
  },
  "dependencies": {
    // Aztec core (subset — only what ContractService needs):
    "@aztec/aztec.js": "v4.1.0-rc.4",
    "@aztec/stdlib": "v4.1.0-rc.4",
    "@aztec/pxe": "workspace:*"
    // NO @obsidion/l1-bridge, NO @obsidion/sdk
  }
}
```

#### New `src/index.ts` for `@obsidion/contracts`

```typescript
// Contract artifacts
export * from "./artifacts/index.js"

// ContractService
export * from "./services/contractService/index.js"

// Registry URLs (for consumers who need to configure ContractService)
export { ADDRESS_REGISTRY_URL, ARTIFACT_REGISTRY_URL } from "./utils/registryUrls.js"
```

---

### `@obsidion/sdk` (stays at `packages/sdk/`, or rename to `packages/sdk/`)

**Everything not moved to contracts stays here.**

#### TypeScript source (→ `src/`)

| Source | Contents |
|--------|----------|
| `src/services/ServiceBase.ts` | Base class for all services |
| `src/services/modules/*` | Auth & recovery service modules (6 files) |
| `src/services/TokenService.ts` | Token deployment & management |
| `src/services/TokenBridgeService.ts` | Token bridge service |
| `src/services/PaylinkService.ts` + `paylink/*` | Paylink claim & processor (9 files) |
| `src/services/EmailRegistryService.ts` | Email verification |
| `src/services/IdentityRegistryService.ts` | Identity registry |
| `src/services/ClientFeeService.ts` | Client-side fee service |
| `src/obsidion/*` | ObsidionAccount, ObsidionWallet, wallet backends (~35 files) |
| `src/feePaymentMethod/*` | FPC implementations (15 files) |
| `src/email/*` | Email utilities (5 files) |
| `src/identity/*` | ZK passport helpers (3 files) |
| `src/twitter/*` | Twitter attestation (3 files) |
| `src/utils/*` | Full utils (minus the 2 registry URL constants extracted to contracts) |

#### Updated `package.json`

```jsonc
{
  "name": "@obsidion/sdk",
  "dependencies": {
    "@obsidion/contracts": "workspace:*",  // NEW — replaces inline artifacts/contractService
    "@obsidion/l1-bridge": "workspace:*",  // existing
    // ... all existing @aztec/*, @noble/*, etc.
  }
}
```

#### Updated `src/index.ts`

```typescript
// Re-export everything from @obsidion/contracts so existing consumers don't break
export * from "@obsidion/contracts"

// SDK-specific exports
export * from "./services/index.js"
export * from "./obsidion/index.js"
export * from "./feePaymentMethod/index.js"
export * from "./email/index.js"
export * from "./identity/index.js"
export * from "./twitter/index.js"
export * from "./utils/index.js"
```

**Key: SDK re-exports contracts.** All existing `import { X } from "@obsidion/sdk"` continue to work. No breaking changes for `front-core`, `backend`, etc.

#### Tests that stay in SDK

| Directory | Notes |
|-----------|-------|
| `test/account/` | Account tests |
| `test/alpha_account/` | Alpha account tests |
| `test/authenticators/` | Auth module tests |
| `test/auto-shield/` | Auto-shielder tests |
| `test/email/` | Email registry tests |
| `test/paylink/` | Paylink tests (all variants) |
| `test/recovery/` | Recovery tests |
| `test/token/` | Token & bridge tests |
| `test/utils/` | Test helpers |
| `test/identity/`, `test/zkPassport/` | Identity tests |
| `scripts/*.test.ts` | Utility test scripts |

#### Config that stays

| File | Notes |
|------|-------|
| `vite.config.ts` | Vitest config — stays (tests stay in SDK) |
| `benchmark/` | Paylink benchmarks |
| `docs/` | Architecture docs |

---

## Import path changes across the monorepo

| Package | Current import | After split |
|---------|---------------|-------------|
| `bridge-relayer` | `import type { ContractService } from "@obsidion/sdk"` | `from "@obsidion/contracts"` |
| `backend/fees` | `import { ContractService, DEFAULT_CONTRACTS } from "@obsidion/sdk"` | `from "@obsidion/contracts"` |
| `front-core` | `import { ... } from "@obsidion/sdk"` | **No change** (SDK re-exports contracts) |
| `backend/src/deploy.ts` | `import { ... } from "@obsidion/sdk"` | **No change** (SDK re-exports) |
| `mobile/obsidion/aztec-contracts-mobile` | Wrapper around `@obsidion/sdk` | Update to depend on both `@obsidion/contracts` + `@obsidion/sdk` |
| `mobile/obsidion/front-core-mobile` | Wrapper around `@obsidion/front-core` | **No change** |

## Root-level monorepo changes

| File | Change |
|------|--------|
| `pnpm-workspace.yaml` | Rename `packages/aztec-contracts` → `packages/sdk`, add `packages/contracts` |
| `package.json` root scripts | Update any refs to `aztec-contracts` path |
| `scripts/build_contracts.sh` | Update Noir source path to `packages/contracts/contracts/` |
| `scripts/codegen.sh` | Update artifact output path to `packages/contracts/src/artifacts/` |
| `.github/workflows/*` | Update build order if CI builds packages individually |
| All workspace `package.json` files | Any `"@obsidion/sdk": "workspace:*"` refs keep working (package name unchanged), but path-based refs to `aztec-contracts/` must update to `sdk/` |

## Dependency graph after split

```
@obsidion/contracts (NEW)
    └─ @aztec/* core packages only
        (NO @obsidion/l1-bridge, NO @obsidion/sdk)

@obsidion/sdk
    ├─ @obsidion/contracts
    ├─ @obsidion/l1-bridge
    └─ @aztec/* packages

@obsidion/l1-bridge
    ├─ @obsidion/contracts
    └─ @aztec/*, viem, etc.

ens-gateway
    ├─ @obsidion/contracts
    └─ @obsidion/l1-bridge

bridge-relayer
    ├─ @obsidion/contracts
    ├─ @obsidion/sdk (for wallet backend)
    └─ @obsidion/l1-bridge
```

## Build order

1. `@obsidion/contracts` — zero internal deps
2. `@obsidion/l1-bridge` — no change
3. `@obsidion/sdk` — depends on contracts + l1-bridge
4. Everything else (backend, front-core, bridge-relayer, etc.)

## Implementation steps

1. Rename `packages/aztec-contracts/` → `packages/sdk/`. Update `pnpm-workspace.yaml` and all workspace references.
2. Create `packages/contracts/` directory with new `package.json`, `tsconfig.json`
3. Move `src/artifacts/` and `src/services/contractService/` to new package
4. Extract `ADDRESS_REGISTRY_URL` + `ARTIFACT_REGISTRY_URL` into `contracts/src/utils/registryUrls.ts`
5. Move `contracts/` (Noir sources) and `circuits/` to new package
6. Move fixture generators (`scripts/generate-*.mjs`, `scripts/sync-*.mjs`) to new package
7. Move `test/contractService/` and `test/fixtures/` to new package
8. Update SDK's `package.json`: add `@obsidion/contracts: workspace:*`
9. Update SDK's `src/index.ts`: re-export from `@obsidion/contracts`
10. Remove moved files from SDK, update internal imports in SDK (`../../artifacts` → `@obsidion/contracts`)
11. Update `bridge-relayer`, `backend/fees` imports: `@obsidion/sdk` → `@obsidion/contracts` for ContractService
12. Update root `pnpm-workspace.yaml` to include `packages/contracts`
13. Update root build scripts paths (`build_contracts.sh`, `codegen.sh`) for new Noir source location
14. Update all workspace refs that pointed to `packages/aztec-contracts` → `packages/sdk`
15. Run `pnpm install` to resolve workspace links
16. Verify: `pnpm build` from root passes (contracts → sdk → everything)
17. Verify: `pnpm test` in both packages passes

## Verification

- `cd packages/contracts && pnpm build` — compiles cleanly with zero SDK deps
- `cd packages/sdk && pnpm build` — still builds (imports from contracts)
- `pnpm build` from root — full monorepo builds in correct order
- `cd packages/sdk && pnpm test` — all existing tests pass
- `cd packages/contracts && pnpm test` — ContractService tests pass
- Grep for stale `from "@obsidion/sdk"` in bridge-relayer/fees — none remain for ContractService imports

---

# PR2: Sandbox Deposit Flow

### Part A: Mobile — Network-Aware Config + Non-WC Deposit Mode

#### A1. `packages/mobile/wallet-mobile/src/wallet/config.ts`

Make chain, RPC, and L1 contract addresses network-aware.

- Import `foundry` from `viem/chains`, import `NETWORK` from `../config`
- Two RPC env vars: `EXPO_PUBLIC_L1_RPC_LOCAL` (sandbox, default `http://localhost:8545`) and `EXPO_PUBLIC_SEPOLIA_RPC_URL` (testnet). Export `L1_RPC_URL` that picks based on `NETWORK`.
- `TARGET_CHAIN`: `foundry` for sandbox, `sepolia` for testnet
- **L1 contract addresses fetched from address registry** (see Part E). Remove hardcoded Sepolia addresses. Export mutable `L1_ADDRESSES` object populated at startup from registry. Fallback to Sepolia defaults until registry fetch completes.
- Keep `MAINNET_CHAIN`, `MAINNET_USDC_ADDRESS` unchanged

#### A2. `packages/mobile/wallet-mobile/src/contexts/WalletConnectContext.tsx`

Support non-WC mode so deposit flow works without WalletConnect being connected.

- Replace `SEPOLIA_RPC_URL` import with the new `L1_RPC_URL` from `../wallet/config`
- Update 3 usage sites (import, publicClient transport, wallet_addEthereumChain)
- WC-independent methods (`generateDepositAddress`, `resetTransaction`, `beginAwaitingSignature`, `markTxFailed`, `watchTransaction`) already work without WC — no changes needed
- WC-dependent methods (`connect`, `sendDeposit`, `disconnect`, `refreshBalance`) stay as-is — they just won't be called on sandbox

#### A3. `packages/mobile/wallet-mobile/src/hooks/useDepositFlow.ts`

On sandbox, skip wallet picker and go straight to manual transfer.

- Import `NETWORK` from `../config`
- `openDepositFlow()`: if sandbox, set step to `"manual"` and call `handleTransferManually()` directly (generates stealth address, shows manual screen)
- `handleManualBack()`: if sandbox, close the flow entirely (no wallet picker to go back to)
- `manualTransferProps.networkName`: `"Anvil (Local)"` on sandbox
- Add `handleTransferManually` to `openDepositFlow` dependency array

#### A4. `packages/mobile/wallet-mobile/src/wallet/appkit.ts`

Guard AppKit initialization for sandbox.

- Import `NETWORK` from `../config`
- Try simpler approach first: let AppKit init with `foundry` chain + empty `projectId`. On sandbox we never call `connect()`.
- If AppKit crashes on init with empty projectId, wrap `createAppKit()` in a conditional and export null/dummy for sandbox.

---

### Part B: Backend — L1 Contract Deployment for Sandbox

#### B1. `packages/backend/src/deploy.ts` — Add L1 deployment step

Currently deploys L2 bridge + tokens but assumes L1 contracts exist. For sandbox, deploy them.

- Add new step: "Step F0: Deploy L1 bridge infrastructure (sandbox only)"
- New CLI flag: `--depositorAddress <0x...>` — L1 address to receive minted test USDC + ETH for gas on sandbox. Can be an Anvil test account or an external wallet (e.g., Rabby).
- When `network === "sandbox"` and `portalAddress` is not provided:
  - Import `deployBridgeContracts`, `initializePortal`, `mintTestTokens` from `@obsidion/l1-bridge`
  - Create L1 viem clients (publicClient + walletClient using Anvil relayer key)
  - Get `registryAddress` from node info
  - Call `deployBridgeContracts()` → get `tokenPortal`, `testToken`, `stealthDepositFactory`
  - Deploy ObsidionStealthResolver on L1 (for ens-gateway CCIP-Read)
  - After L2 bridge + token deploy, call `initializePortal()` to link L1 portal → L2 bridge
  - If `--depositorAddress` provided: mint MockERC20 (e.g. 10,000 USDC) + send ETH (e.g. 10 ETH) to that address
  - Write all L1 addresses to `deployed-contracts.json` via `saveL1Addresses()` (see Part E)
- On testnet, behavior unchanged (uses `--portalAddress` flag + external USDC via `--tokenAddresses`)

**Files:**
- `packages/backend/src/deploy.ts` — L1 deployment section + depositor minting
- `packages/backend/src/deploy.types.ts` — add `depositorAddress?: string`
- `packages/backend/scripts/deploy.ts` — add `--depositorAddress` CLI option

#### B2. `packages/backend/bridge-relayer/src/createRelayerBackend.ts`

No changes needed. `isSandbox` flag already exists. Relayer runs as a separate process via `start-servers-sandbox.sh`.

---

### Part C: Server Scripts

#### C1. `packages/mobile/wallet-mobile/scripts/start-servers-sandbox.sh`

Add bridge-relayer to the services.

- Add port 3457 to the kill list
- Bridge-relayer fetches L1 + L2 addresses from ContractService (address registry) at startup. Only secrets passed as env vars:
  ```bash
  (cd "$BACKEND_DIR/bridge-relayer" && \
    RELAYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
    ADDRESS_REGISTRY_URL=http://localhost:8082 \
    npx tsx app.ts) &
  PID_RELAYER=$!
  ```
- This requires PR1 (bridge-relayer imports `@obsidion/contracts`) and refactoring `bridge-relayer/app.ts` to use ContractService for address lookup instead of env vars.

#### C2. ENS gateway — Run in full mode with L1 resolver

Currently runs with `TAG_RESOLVER_ONLY=true`. For deposits, needs full mode.

- Start ens-gateway Postgres: `docker compose up -d` + run migration SQL
- Remove `TAG_RESOLVER_ONLY=true` from ens-gateway start line
- ENS gateway can also use ContractService for L1 addresses (same pattern as bridge-relayer). Remaining env vars: `GATEWAY_SIGNER_PRIVATE_KEY` (Anvil key), `RELAYER_URL=http://localhost:3457`, `IS_TEST_MODE=true`, `ADDRESS_REGISTRY_URL=http://localhost:8082`
- `deploy.ts` deploys the L1 resolver as part of sandbox L1 setup and saves `RESOLVER_ADDRESS` to registry

---

### Part D: Deploy Workflow (User-facing)

```bash
# 1. Start Aztec sandbox
aztec start --local-network

# 2. Deploy all contracts (L1 + L2) + mint test USDC to depositor
pnpm run:deploy -n sandbox --version 0.9.0 --deployTokens --depositorAddress 0xYourRabbyAddress

# 3. Start all servers (email-registry, paylink-storage, ens-gateway, address-registry, bridge-relayer)
cd packages/mobile/wallet-mobile && ./scripts/start-servers-sandbox.sh

# 4. Start mobile app
EXPO_PUBLIC_NETWORK=sandbox pnpm start --reset-cache
```

Deposit testing:
```bash
# Copy stealth address from manual transfer screen, then:
cast send <MOCK_ERC20> "transfer(address,uint256)" <STEALTH_ADDR> 1000000 \
  --rpc-url http://localhost:8545 \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
```

---

### Part E: Address Registry — Serve L1 Addresses

#### E1. Registry format — Add `l1Addresses` section

```json
{
  "0.9.0": { "/* existing per-contract L2 entries */": {} },
  "l1Addresses": {
    "sandbox": {
      "token": "0x...",
      "portal": "0x...",
      "factory": "0x...",
      "resolver": "0x..."
    },
    "testnet": {
      "token": "0x441cba663f55f0fc1280a58ae92d6120d2a99ed8",
      "portal": "0x0b6da55060b5905626617612293a4550e6df26e6",
      "factory": "0x635f237e666eb910b9aad22abd04e919f5e624f5",
      "resolver": "0x5afec9e0bb5d791880f2f19ed1f0522989cadce7"
    }
  }
}
```

#### E2. `packages/backend/src/deploy.ts` — Write L1 addresses to registry

- Add `saveL1Addresses(network, { token, portal, factory, resolver })` helper
- Pre-populate testnet section with confirmed Sepolia addresses (from colleague's deployment)
- Call after L1 deployment (sandbox) or pre-populate (testnet)

#### E3. `packages/backend/address-registry/serve.ts`

No changes — already serves full JSON.

#### E4. ContractService — Add `getL1Addresses()` method

No new service needed. ContractService already fetches `deployed-contracts.json` from the address registry and caches it. Add a `getL1Addresses()` method that reads the `l1Addresses[network]` section from the same cached response.

**Changes to `packages/contracts/src/services/contractService/ContractService.ts`:**
- Add `getL1Addresses(): Promise<{ token: string; portal: string; factory: string; resolver: string }>`
- Reads from the already-cached registry JSON (`l1Addresses[this.network]`)
- Returns the 3 L1 addresses for the current network

**Update `wallet/config.ts`:**
- Remove hardcoded `MOCK_ERC20_ADDRESS`, `TOKEN_PORTAL_ADDRESS`, `STEALTH_FACTORY_ADDRESS`
- Consumers call `contractService.getL1Addresses()` instead

**Update consumers** (`useDepositFlow.ts`, `WalletConnectContext.tsx`):
- Replace `MOCK_ERC20_ADDRESS` imports with L1 address from ContractService

---

## Files Summary

| File | PR | Change |
|------|-----|--------|
| `packages/contracts/` (new) | PR1 | New package with artifacts + ContractService + Noir sources |
| `packages/sdk/` | PR1 | Remove moved files, add dep on `@obsidion/contracts`, re-export |
| `bridge-relayer`, `backend/fees` | PR1 | Update ContractService imports to `@obsidion/contracts` |
| Root `pnpm-workspace.yaml` | PR1 | Add contracts package |
| `mobile/wallet-mobile/src/wallet/config.ts` | PR2 | Network-aware chain + RPC + L1 addresses from registry |
| `mobile/wallet-mobile/src/contexts/WalletConnectContext.tsx` | PR2 | Use resolved L1 RPC |
| `mobile/wallet-mobile/src/hooks/useDepositFlow.ts` | PR2 | Skip wallet picker on sandbox |
| `mobile/wallet-mobile/src/wallet/appkit.ts` | PR2 | Guard or allow AppKit with foundry chain |
| `backend/src/deploy.ts` | PR2 | L1 contract deployment for sandbox + depositor minting |
| `backend/src/deploy.types.ts` | PR2 | `depositorAddress`, `l1Addresses` registry format |
| `backend/scripts/deploy.ts` | PR2 | `--depositorAddress` CLI option |
| `mobile/wallet-mobile/scripts/start-servers-sandbox.sh` | PR2 | Add bridge-relayer + full ens-gateway |
| `backend/address-registry/deployed-contracts.json` | PR2 | Gets `l1Addresses` section |
| `packages/contracts/src/services/contractService/ContractService.ts` | PR2 | Add `getL1Addresses()` method |
| `l1-bridge/src/deploy.ts` | PR2 | Possibly add resolver deployment export |

---

## Review Notes — Issues & Gaps

### PR1 Issues

**1. Relative path imports to `aztec-contracts/` throughout backend (MUST FIX)**

The rename `aztec-contracts → sdk` will break ~20+ relative path imports in backend packages. These use `../../../aztec-contracts/...` paths, not the `@obsidion/sdk` package name:

```
bridge-relayer/scripts/setup-local.ts → "../../../aztec-contracts/test/utils/helper.js"
bridge-relayer/test/*.test.ts         → "../../../aztec-contracts/test/utils/helper.js"
fees/src/FPCDeployer.ts               → "../../../aztec-contracts/src/artifacts/target/..."
fees/src/FeeJuiceBridgeHandler.ts     → "../../../aztec-contracts/src/utils/helper.js"
fees/src/FeeJuiceBridgeHandler.ts     → "../../../aztec-contracts/src/obsidion/ObsidionWallet.js"
fees/test/*.test.ts                   → "../../../aztec-contracts/..." (many files)
```

All these must update to `../../../sdk/...` (or better, import from `@obsidion/sdk` / `@obsidion/contracts` package names instead of relative paths).

**2. Contracts package.json deps are incomplete**

ContractService imports from these `@aztec/*` packages (verified):
- `@aztec/aztec.js` (fields, node, contracts)
- `@aztec/stdlib` (aztec-address, abi, contract, noir)
- `@aztec/wallet-sdk` (base-wallet)
- `@aztec/pxe` (client/lazy — type only)

The plan's package.json only lists 3 of these. Missing `@aztec/wallet-sdk`.

**3. `test/fixtures/` split needs care**

`test/fixtures/` contains cert chain and zkPassport fixtures. Cert chain fixtures are used by app-attest tests (which test FPC code that stays in SDK). Only move fixtures that are exclusively needed by ContractService tests. Most fixtures should stay in SDK.

### PR2 Issues

**4. C1: Bridge-relayer should fetch addresses from ContractService (RESOLVED)**

After PR1, bridge-relayer imports `@obsidion/contracts`. Instead of passing ~10 env vars, refactor `app.ts` to use `ContractService.getL1Addresses()` for L1 addresses and `ContractService.getContractAddress()` for L2 addresses (bridge, token). Only true secrets remain as env vars:
- `RELAYER_PRIVATE_KEY` (Anvil key for sandbox)
- `ADDRESS_REGISTRY_URL` (points to localhost:8082 for sandbox, or the default prod URL)

The start script simplifies to just:
```bash
(cd "$BACKEND_DIR/bridge-relayer" && \
  RELAYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  ADDRESS_REGISTRY_URL=http://localhost:8082 \
  npx tsx app.ts) &
```

**5. C2: ENS gateway needs Postgres — add to start script**

The colleague changed ens-gateway to Postgres (`PgUserStore`, `PgAppAttestStore`). `start-servers-sandbox.sh` needs to:
- Start ens-gateway's Postgres via `docker compose up -d` (uses `ens-gateway/docker-compose.yml`, default port 5432)
- Run the migration SQL (`ens-gateway/src/db/migrations/001_create_users_and_name_bindings.sql`)
- Pass `DATABASE_URL` or default PG vars to the ens-gateway process

Straightforward addition to the script — same pattern as the existing email-registry Postgres setup.

**6. B1: ObsidionStealthResolver deployment — extract to l1-bridge (RESOLVED)**

The resolver deployment code currently lives only in `ens-gateway/scripts/local-ens-setup/setup-local-ens.ts`. Extract it into `@obsidion/l1-bridge` as a `deployResolver()` export alongside the existing `deployBridgeContracts()`. Then `deploy.ts` can import and call it.

Files to change in l1-bridge:
- Move resolver Solidity source + compiled artifact into l1-bridge (or reference ens-gateway's Foundry output)
- Add `deployResolver(walletClient, publicClient, signerAddress, ...)` export to `l1-bridge/src/deploy.ts`
- Export from `l1-bridge/src/index.ts`

**7. A1 vs E4: Fallback strategy contradiction**

A1 says "Fallback to Sepolia defaults until registry fetch completes" but E4 says "Remove hardcoded MOCK_ERC20_ADDRESS, TOKEN_PORTAL_ADDRESS, STEALTH_FACTORY_ADDRESS." If we remove them, there are no fallback values.

Resolution: Keep Sepolia addresses as initial defaults in `wallet/config.ts`. `ContractService.getL1Addresses()` overwrites them once the registry fetch completes. This gives synchronous access for EIP-681 URI building (which runs before the async fetch returns on testnet).

**8. AppKit sandbox initialization — uncertain**

A4 says "try simpler approach: let AppKit init with foundry chain + empty projectId." Reown AppKit may throw on empty `projectId`. Needs testing. If it crashes, the conditional guard approach is the fallback.

---

## Verification

**PR1:**
- `cd packages/contracts && pnpm build` — compiles with zero SDK deps
- `cd packages/sdk && pnpm build` — still builds
- `pnpm build` from root — full monorepo builds in correct order
- All existing tests pass in both packages
- `grep -r "aztec-contracts" packages/` — no stale path references remain

**PR2:**
- `pnpm build` in backend — no type errors
- Default `EXPO_PUBLIC_NETWORK=testnet` — deposit flow unchanged (wallet picker, Sepolia)
- Sandbox E2E: deploy → start servers → mobile → copy address → cast send → auto-sweep → L2 claim
