# Attested Ledger Removal Plan

> **Status**: Planning
> **Date**: 2026-03-24
> **Context**: The attested portal/ledger system (P256 receipts, capsule transport,
> RecipientEvent/SenderEvent, on-device provenance tracking) is being removed entirely. The Nitro
> enclave co-signing approach (V3) replaces it, but Nitro contract integration is separate future
> work — this plan only covers removal.

---

## What's being removed

- **P256 receipt signing** — sender signs receipts for each transfer, recipient verifies
- **Capsule transport** — 16-field signed capsules in token contract, 1-field randomness capsules in
  paylink contracts
- **RecipientEvent / SenderEvent** — custom private log events carrying P256 signatures
- **AttestedLedger** — on-device KV-store tracking note provenance, annotations, deposit records
- **Escrow anchor tracking** — paylink's `escrow_anchor_hash` linking claims to deposits

## What's NOT being removed

- **App Attest FPC** — `app_attest_fpc`, `app_attest_lib`, backend `fees/src/appAttest/` stay
- **Twitter attestation** — `src/twitter/att_verifier_parsing/` is unrelated, stays
- **balance_set_receipt.nr** — despite the name, just a PrivateSet<UintNote> wrapper, stays
- **Nitro enclave contracts** — separate future work, not part of this plan

---

## Phase 1: Noir Contracts

### ObsidionToken (`contracts/obsidion_token/src/main.nr`)

- **Remove** `RecipientEvent` and `SenderEvent` structs
- **`transfer_private_to_private()`**: remove capsule load/delete (`capsules::load()`,
  `capsules::delete()`), remove RecipientEvent + SenderEvent emission, remove receipt nullifier
  (`RECEIPT_NULLIFIER_DOMAIN`). Simplify to: pop inputs, insert outputs, emit standard note logs.
- **`burn_private()`**: remove capsule load/delete, remove SenderEvent emission. Keep the burn
  logic itself.
- **Keep**: balance set operations, `shield`, `unshield`, `mint_to_private`, supply tracking

### Paylink note lib (`contracts/libs/paylink_note/src/lib.nr`)

- **Remove** `transfer_with_capsule()` function entirely
- **Replace** with a direct call helper to `ObsidionToken::transfer_private_to_private()` — no
  capsule, no manual randomness

### Paylink contracts (`paylink_email`, `paylink_twitter`, `paylink_zkp_name`)

All three in `contracts/paylink/paylink_*/src/main.nr`:

- **Remove** capsule slot constants (`DEPOSIT_CAPSULE_SLOT`, `CLAIM_CAPSULE_SLOT`,
  `REFUND_CAPSULE_SLOT`)
- **Remove** `escrow_anchor_hash` references
- **Replace** all `transfer_with_capsule()` calls with direct transfer calls in `deposit()`,
  `claim()`/`execute_claim()`, `refund_pre_claim()`/`refund_post_claim()`/`execute_refund()`
- **Keep**: claim/refund auth logic (email JWT verification, twitter auth, zkp name verification)

### Keep as-is

- `balance_set_receipt.nr` — PrivateSet wrapper, not receipt-specific
- `app_attest_fpc` + `app_attest_lib` — FPC stays

---

## Phase 2: SDK Services

### Delete entire directory: `src/attestedLedger/`

Files:
- `attestedLedger.ts` (~12,500 LOC) — core ledger class
- `receiptCrypto.ts` — P256 signing, capsule encoding, payload builders
- `types.ts` — AuthoritativeStatus, ProvenanceType, NoteAnnotation, ReceiptRecord, etc.
- `dataSource.ts` — PxeDataSource for RecipientEvent/SenderEvent discovery
- `noteHash.ts` — UintNote hash computation
- `supportExport.ts` — test data export helpers
- `index.ts` — re-exports
- `tests/attestedLedger.test.ts` — unit tests
- `tests/paylinkProvenance.test.ts` — unit tests

### TokenService.ts (`src/services/TokenService.ts`) — MODIFY

- Remove `attestedLedger` field, constructor param, `setAttestedLedger()` method
- Remove import of `AttestedLedger`
- **`sendToken()`**: remove `attestedLedger.buildTransferCapsule()` call — call
  `transfer_private_to_private()` directly without capsule
- **`buildBurnCapsule()`**: remove entirely — `burn_private()` no longer needs a capsule
- Remove commented-out `getBalances()` / `computeBalances()` that reference attestedLedger

### PaylinkService.ts (`src/services/PaylinkService.ts`) — MODIFY

- Remove `attestedLedger?` field and `requireAttestedLedger()` check
- Remove import of `AttestedLedger`
- **Remove** `buildPaylinkTransferCapsules()` entirely — no capsules needed
- **Remove** capsule slot constants (`DEPOSIT_CAPSULE_SLOT`, `CLAIM_CAPSULE_SLOT`,
  `REFUND_CAPSULE_SLOT`)
- **`resolveEscrowNote()`**: remove attestedLedger dependency — replace with direct PXE note query
  for escrow balance
- **Simplify** `createPaylinkContract()`, `claimPaylink()`, `refundPaylink()` to use direct
  transfers without capsule building

### SDK exports (`src/index.ts`) — MODIFY

- Remove `export * from "./attestedLedger/index.js"`

---

## Phase 3: Tests

### Delete entirely

- `test/attestedLedger/` — all integration tests:
  - `attestedlLedgerIntegration.test.ts`
  - `depositIntegration.test.ts`
  - `exitProvenanceIntegration.test.ts`
  - `paylinkProvenanceIntegration.test.ts`
  - `benchmark.test.ts`
- `test/utils/mockAttestedLedger.ts`
- `test/utils/attestationGenerator.ts`

### Modify (remove attestedLedger/capsule dependency)

- `test/token/token.test.ts` — remove `createMockAttestedLedger()`, remove capsule setup
- `test/token/balanceBenchmark.test.ts` — same
- `test/paylink/paylinkService.test.ts` — remove capsule assertions, simplify
- `test/paylink/email/happy-path.test.ts` — remove provenance checks
- `test/paylink/email/failures.test.ts` — same
- `test/paylink/twitter/happy-path.test.ts` — remove provenance checks
- `test/paylink/twitter/failures.test.ts` — same
- `test/paylink/zkpName/happy-path.test.ts` — remove provenance checks
- `test/paylink/zkpName/failures.test.ts` — same

---

## Phase 4: Backend + Frontend

### No changes needed

- `packages/backend/fees/src/appAttest/` — FPC app attest stays
- `packages/front-core/` — no attestedLedger dependency (verified)
- `packages/mobile/` — no attestedLedger dependency (verified)

---

## Phase 5: Documentation

- Mark `docs/state-migration/ATTESTED_PORTAL_AND_LEDGER.md` as superseded

---

## Execution order

1. **Contracts** (Phase 1) — simplify ObsidionToken + paylink Noir code (removes capsule
   expectations from on-chain logic)
2. **SDK** (Phase 2) — delete attestedLedger dir, simplify TokenService + PaylinkService (removes
   capsule building from client)
3. **Tests** (Phase 3) — delete/modify tests to match new contract + SDK shape
4. **Build + verify** — `pnpm build` from root, run remaining tests

---

## Key methods being removed from AttestedLedger

These are the methods that services currently depend on. They are deleted, not replaced:

| Method                        | Used by          | Purpose                                      |
| ----------------------------- | ---------------- | -------------------------------------------- |
| `buildTransferCapsule()`      | TokenService     | P256-signs 16-field capsule for transfers     |
| `buildPaylinkCapsuleData()`   | PaylinkService   | Wraps buildTransferCapsule + noteHashInner    |
| `resolveEscrowNote()`         | PaylinkService   | Finds escrow deposit note for claim/refund    |
| `computeBalances()`           | TokenService     | Sums annotated notes (currently unused)       |
| `syncNewNoteAnnotations()`    | —                | Syncs provenance from PXE events              |
| `markNoteAuthoritativeByReceipt()` | —           | Marks notes as verified via P256 receipt      |
