# PaylinkEmail Merge — Completed Refactor

## TL;DR (200 words)

Merged `send_to_email` (L2-only) and `l1_send_to_email` (L1 bridge) into a single unified Noir contract `PaylinkEmail` at `contracts/paylink/paylink_email/`. The contract has two initializers (`deposit_l2`, `deposit_l1`), two claim methods (`claim_l2`, `claim_l1`), three refund methods (`refund_post_claim`, `refund_grace_period`, `refund_l1`), and `verify_private_authwit` for bridge burn authorization. Claim path is independent of deposit path — a paylink funded via L1 can be claimed on L2 and vice versa. The TS service layer (`PaylinkService`, `PayToEmailService`) was updated to route `paylinkEmail` type through the correct initializer name (`deposit_l2` instead of `constructor`) and pass `constructorArtifact` to `getContractInstanceFromInstantiationParams`. A new bridge interface stub (`paylink_email_interface`) was created so token bridge can call `deposit_l1`. The token bridge got a new `claim_private_paylink_email` method. Backend `BridgeService`/`L2Claimer` default to `paylinkEmail` type. All 7 L2 e2e tests pass (deposit, claim with Google+Apple JWT, refund grace period, URL parsing, claimed check). L1 bridge test is written but blocked by a pre-existing L1 portal ABI mismatch unrelated to this refactor. Old contracts/services kept as reference.

---

## What Changed

### Noir Contracts

**New: `contracts/paylink/paylink_email/`** — Unified contract with 8 methods:
- `deposit_l2` (initializer) — L2 escrow, transfers tokens from sender
- `deposit_l1` (initializer) — L1 bridge path, no token transfer (bridge already minted)
- `claim_l2` — JWT verify + L2 token transfer to claimer
- `claim_l1` — JWT verify + exit to L1 via bridge
- `refund_post_claim` — refund after claim window closes (now > until_claimable)
- `refund_grace_period` — refund before claim window opens (now < from_claimable)
- `refund_l1` — refund to L1 via bridge after claim window
- `verify_private_authwit` — schnorr signature verification for bridge burn auth

**New: `contracts/libs/paylink_email_interface/`** — Stub contract with only `deposit_l1` signature for the token bridge to call.

**Modified: `contracts/token_bridge/`** — Added `paylink_email_interface` dependency and new `claim_private_paylink_email` method that internally calls `PaylinkEmail::deposit_l1`. Fixed duplicate imports.

### TS Service Layer

**`src/services/PaylinkService.ts`**
- `createPaylinkContract`: detects `paylinkEmail` type, uses `deposit_l2` as initializer name (not `constructor`), calls `contract.methods.deposit_l2`
- `createL1PaylinkContract`: uses `deposit_l1` as initializer name
- `getContractInstance`: accepts optional `initializerName` param, passes as `constructorArtifact`
- `reconstructPaylinkContractAndConsumeNote`: resolves `paylinkEmail` directly (not via `getContractNameForType`)
- `claimPaylink`: accepts optional `bridgeParams` for L1 exit
- `getClaimService`: routes `paylinkEmail` to `PayToEmailService`

**`src/services/PayToEmailService.ts`**
- `claimPayment`: accepts optional `bridgeParams`, routes to `claim_l1` (with bridge) or `claim_l2` (new contract) or `claim` (legacy fallback)
- Added `L1BridgeParams` interface

**`src/services/contractService/constants.ts`**
- Added `paylinkEmail: "paylinkEmail"` to `DEFAULT_CONTRACTS`

**`src/services/contractService/utils.ts`**
- Added `PaylinkEmailContractArtifactJson` import and mapping in `getHardcodedArtifact`

**`src/services/paylink/PaylinkProcessorFactory.ts`**
- Added `case DEFAULT_CONTRACTS.paylinkEmail` mapping to `EmailPaylinkProcessor`

**`src/services/index.ts`**
- Changed wildcard re-exports to explicit named exports to avoid `L1BridgeParams` name collision

**`src/artifacts/index.ts`** / **`src/artifacts/PaylinkEmail.ts`**
- Generated artifact export for PaylinkEmail

### Backend (Bridge Relayer)

**`packages/backend/bridge-relayer/src/L2Claimer.ts`**
- Default `paylinkType` changed to `"paylinkEmail"`
- Routes `paylinkEmail` to `bridge.methods.claim_private_paylink_email`

**`packages/backend/bridge-relayer/src/BridgeService.ts`**
- Default `paylinkType` changed to `"paylinkEmail"` in `registerPaylinkContractBridge`, `claimOnL2Private`, `processDeposit`
- `registerPaylinkContractBridge` passes `constructorArtifact: "deposit_l1"` for `paylinkEmail`

### Tests

**New: `test/paylink/e2ePaylinkEmail.test.ts`** — L2 e2e test (7 tests, all passing):
1. Computes email commitment hash
2. Creates paylink via `deposit_l2`
3. Parses paylink URL
4. Checks if paylink is claimed
5. Claims via `claim_l2` (Google JWT)
6. Creates and claims with Apple JWT
7. Refunds during grace period

**New: `test/bridge/e2eBridgePaylinkEmail.test.ts`** — L1 bridge e2e test (written, blocked by pre-existing L1 portal ABI mismatch)

**Modified: `test/bridge/helpers/twoUserTestHarness.ts`** — Added `"paylinkEmail"` to `paylinkType` union

### Config

**`packages/aztec-contracts/tsconfig.json`** — Added `@aztec/pxe/*` path mappings to local workspace `.d.ts` files. Fixes PXE type mismatch between local workspace and npm packages (zero TS errors).

---

## Files/Folders Affected

```
# New files
contracts/paylink/paylink_email/Nargo.toml
contracts/paylink/paylink_email/src/main.nr
contracts/libs/paylink_email_interface/Nargo.toml
contracts/libs/paylink_email_interface/src/main.nr
src/artifacts/PaylinkEmail.ts
src/artifacts/target/paylink_email/
test/paylink/e2ePaylinkEmail.test.ts
test/bridge/e2eBridgePaylinkEmail.test.ts

# Modified files
contracts/token_bridge/Nargo.toml
contracts/token_bridge/src/main.nr
src/services/PaylinkService.ts
src/services/PayToEmailService.ts
src/services/contractService/constants.ts
src/services/contractService/utils.ts
src/services/paylink/PaylinkProcessorFactory.ts
src/services/index.ts
src/artifacts/index.ts
packages/backend/bridge-relayer/src/L2Claimer.ts
packages/backend/bridge-relayer/src/BridgeService.ts
packages/aztec-contracts/tsconfig.json
test/bridge/helpers/twoUserTestHarness.ts

# Kept as reference (NOT deleted)
contracts/send_to_email/
contracts/l1_send_to_email/
contracts/libs/l1_send_to_email_interface/
src/services/L1PaylinkService.ts
src/services/L1PayToEmailService.ts
```

---

## TODO: Cross-Chain Tests

The L1 bridge test (`e2eBridgePaylinkEmail.test.ts`) is blocked by a pre-existing L1 portal `initializePortal` ABI mismatch (passes 4 args, Solidity expects 3). Same issue blocks `e2eBridgeTwoUsers.test.ts`. Fix that first, then:

- [ ] **L1 deposit + L2 claim**: `deposit_l1` via bridge sweep, then `claim_l2` (tokens stay on L2)
- [ ] **L2 deposit + L1 claim**: `deposit_l2` directly, then `claim_l1` (exit to L1 via bridge)
- [ ] **L1 deposit + L2 refund**: `deposit_l1` via bridge, then `refund_post_claim` or `refund_grace_period` (tokens back on L2)
- [ ] **L2 deposit + L1 refund**: `deposit_l2` directly, then `refund_l1` (exit refund to L1 via bridge)
- [ ] **L1 deposit + L1 claim**: `deposit_l1` via bridge, then `claim_l1` (full L1 round-trip)
- [ ] **L1 deposit + L1 refund**: `deposit_l1` via bridge, then `refund_l1` (L1 refund round-trip)
- [ ] **Burn authwit test**: Port `burnAuthwit.test.ts` for PaylinkEmail — verify `verify_private_authwit` only accepts `burn_private` calls from the deterministic token bridge address (valid authwit from bridge passes, wrong caller is rejected)
- [ ] Fix L1 portal `initializePortal` ABI mismatch in `packages/l1-bridge/src/deploy.ts`
