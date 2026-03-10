# PaylinkEmail — Unified Contract (L2-only)

> **Note**: L1 paylink was removed for the initial release on alpha, but there is a chance we'll
> bring it back. `pr/alpha_account` is the branch that has the latest L1 paylink implementation
> of contract, SDK, and tests.

## TL;DR

Merged `send_to_email` into a single unified Noir contract `PaylinkEmail` at `contracts/paylink/paylink_email/`. All L1 bridge paylink code has been removed. The contract has one initializer (`deposit`), one claim method (`claim`), and two refund methods (`refund_post_claim`, `refund_pre_claim`). Shared note logic (pack/unpack, claim, refund, nullifier) lives in `contracts/libs/paylink_note/`. The TS service layer (`PaylinkService`, `PayToEmailService`) routes `paylinkEmail` type through the `deposit` initializer. All e2e tests pass (deposit, claim with Google+Apple JWT, refund, URL parsing, claimed check).

---

## Contract Methods

- `deposit` (initializer) — L2 escrow, transfers tokens from sender
- `claim` — JWT verify + L2 token transfer to claimer
- `refund_post_claim` — refund after claim window closes (now > until_claimable)
- `refund_pre_claim` — refund before claim window opens (now < from_claimable)

---

## TS Service Layer

**`src/services/PaylinkService.ts`**
- `createPaylinkContract`: detects `paylinkEmail` type, uses `deposit` as initializer name (not `constructor`), calls `contract.methods.deposit`
- `getContractInstance`: accepts optional `initializerName` param, passes as `constructorArtifact`
- `reconstructPaylinkContractAndConsumeNote`: resolves `paylinkEmail` directly (not via `getContractNameForType`)
- `getClaimService`: routes `paylinkEmail` to `PayToEmailService`

**`src/services/PayToEmailService.ts`**
- `claimPayment`: calls `claim` method on the contract

---

## Tests

**`test/paylink/e2ePaylinkEmail.test.ts`** — L2 e2e test:
1. Computes email commitment hash
2. Creates paylink via `deposit`
3. Parses paylink URL
4. Checks if paylink is claimed
5. Claims via `claim` (Google JWT)
6. Creates and claims with Apple JWT
7. Refunds during grace period
