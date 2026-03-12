# Part V — Implementation Status & Roadmap

- [55. Implementation status (as of 2026-03-12)](#55-implementation-status-as-of-2026-03-12)
  - [55.1 Fully implemented](#551-fully-implemented)
  - [55.2 Spec vs implementation gaps](#552-spec-vs-implementation-gaps)
  - [55.3 Test coverage gaps](#553-test-coverage-gaps)
- [56. Improvement opportunities](#56-improvement-opportunities)
  - [56.1 Security improvements](#561-security-improvements)
  - [56.2 Performance optimizations](#562-performance-optimizations)
  - [56.3 Robustness](#563-robustness)
- [57. Roadmap](#57-roadmap)
  - [57.1 High priority (next sprint)](#571-high-priority-next-sprint)
  - [57.2 Medium priority (paylink beta)](#572-medium-priority-paylink-beta)
  - [57.3 Lower priority (hardening)](#573-lower-priority-hardening)
  - [57.4 Deferred (production)](#574-deferred-production)

---

## 55. Implementation status (as of 2026-03-12)

### 55.1 Fully implemented

The following are complete, tested, and ready for alpha:

- **Receipt system**: P256 ECDSA signing/verification, RECEIPT_PAYLOAD_V3 (171 bytes),
  SENDER_CHANGE_PAYLOAD_V1 (170 bytes), byte-safe field packing
- **SenderEvent change note annotation**: on-chain SenderEvent → locate by (txHash, randomness) →
  verify P256 → annotate as ChangeDerived
- **Conservation audit**: `auditTxConservation()` — verifies
  `sum(inputs) == sum(transfers) + sum(change)`
- **Reorg handling**: `rollbackToBlock(N)` deletes annotations above cutoff, preserves receipts,
  resets `lastAnnotatedBlock`. Idempotent re-annotation via noteHashInner keying.
- **syncNewNoteAnnotations**: high-water mark pattern, bulk event fetch (2 PXE queries), in-memory
  Map matching, no-op when caught up
- **Balance computation**: annotation-gated `balance`/`migratableBalance`, dedup by noteHashInner,
  soundness bug protection (phantom notes excluded)
- **Deposit provenance**: `L1DataSource` exists, heuristic matching by amount,
  `rehydrateDepositNotes()` works
- **Paylink fund/claim/refund**: two-step verification (deposit receipt + claimer receipt),
  `escrowAnchorHash` binding. PaylinkEmail flavor fully integrated with ObsidionToken.
- **PxeDataSource**: `getNotes`, `getBlockNumber`, `getRecipientEvents` (bulk), `getSenderEvents`,
  `FakeDataSource` for tests
- **Support export**: `buildSupportExport()` — app-siloed ivsk, registered senders, paylink contract
  instances (no master key exposure)

### 55.2 Spec vs implementation gaps

| Gap                                               | Severity       | Notes                                                                                                                               |
| ------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Enrollment check** (`isEnrolledUser`)           | Deferred       | No L1 portal call during receipt verification. Attacker with revoked enrollment can still produce valid receipts.                   |
| **`userId` domain separator**                     | Deferred       | `computeUserId()` works but lacks explicit `SEP_USER_ID` constant.                                                                  |
| **Withdrawal lifecycle**                          | Deferred       | No `withdraw_intent`/`withdraw_finalized` tracking.                                                                                 |
| **Migration**                                     | Deferred       | No `migrate()`, no snapshot-bound balance.                                                                                          |
| **L1 deposit MPT proof**                          | Deferred       | Heuristic matching only (by amount). No cryptographic proof of L1 event.                                                            |
| **`chain-pruned` hook wiring**                    | App-level      | `rollbackToBlock()` exists but app must wire it to PXE's event stream.                                                              |
| ~~**Receipt on-chain nullification**~~            | ~~Medium~~     | ✅ Done — `push_nullifier(poseidon2_hash_with_separator([noteHashInner], RECEIPT_NULLIFIER_DOMAIN))` in ObsidionToken.              |
| ~~**`buildPaylinkCapsuleData` `l1BlockNumber`**~~ | ~~Bug~~        | ✅ Done — `L1BlockNumberSource` interface added, `buildPaylinkCapsuleData` fetches real L1 block.                                   |
| ~~**Non-email paylink flavors**~~                 | ~~Incomplete~~ | ✅ Done — PaylinkTwitter + PaylinkZKPName contracts, claim services, and tests all use ObsidionToken via shared `paylink_note` lib. |

### 55.3 Test coverage gaps

**Well covered**: receipt verification (16+ scenarios), SenderEvent annotation (15+ scenarios),
reorg handling (7 unit + 2 integration), paylink fund/claim/refund (15+ scenarios), deposit
provenance (9 integration scenarios), conservation audit (7 scenarios), balance computation (7+
scenarios), syncNewNoteAnnotations (5 scenarios), phantom note exclusion (2 scenarios), performance
benchmarks.

**Missing or thin**:

| Area                                       | Gap                                                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| ~~**syncNewNoteAnnotations edge cases**~~  | ✅ Covered — high-water mark boundary no-op, RecipientEvent annotation, invalid sig skipping, SenderEvent annotation, block advancement with no notes |
| ~~**Phantom note explicit tests**~~        | ✅ Covered — phantom note excluded from balance, stays excluded across multiple sync cycles              |
| ~~**Conservation audit edge cases**~~      | ✅ Covered — zero transfer amount, empty inputs, multiple change notes in single tx                      |
| **Double-rollback**                        | No test for rollback(10) then rollback(5) without intermediate annotation                                |
| **Rollback boundary**                      | No test for rollback(N) where note is at exactly block N                                                 |
| **Concurrent balance computation**         | Race conditions between sync and rollback                                                                |
| **`dumpStore`**                            | Zero test coverage                                                                                       |
| **`buildSupportExport`**                   | Zero test coverage                                                                                       |
| ~~**Paylink double-claim/double-refund**~~ | ✅ Covered — email failures test includes double-claim. Receipt nullifier replay test in token.test.ts.  |

---

## 56. Improvement opportunities

### 56.1 Security improvements

- ~~**Receipt on-chain nullification**~~: ✅ Done —
  `poseidon2_hash_with_separator([noteHashInner], RECEIPT_NULLIFIER_DOMAIN)` + `push_nullifier` in
  ObsidionToken. Test covers replay rejection.
- **`userId` domain separator**: add `SEP_USER_ID` constant to prevent cross-domain hash collisions
  in `computeUserId()`.
- **L1 block number commitment**: currently the sender self-reports `l1BlockNumber` in receipts. A
  malicious sender could backdate it. Consider requiring a recent L1 block hash commitment.
- **Enrollment TOCTOU**: even when implemented, `isEnrolledUser("now")` doesn't prove enrollment at
  send time. Would need historical Merkle root snapshots on L1 for point-in-time checks (§29.2).

### 56.2 Performance optimizations

- **`computeBalances` caching**: balance doesn't change between blocks. Cache result keyed by
  `(lastAnnotatedBlock, noteCount)` and invalidate on sync/rollback.
- **Lazy note fetch**: `fetchNotes()` is the bottleneck (~3ms). If no new blocks since last call,
  skip the PXE query entirely.
- **Batch annotation writes**: `syncNewNoteAnnotations` annotates notes sequentially. Could batch KV
  writes in a single `transactionAsync`.
- **`migratableBalance`**: currently hardcoded `0n`. When L1 deposit verification ships, compute it
  from deposit-annotated notes in the same `computeBalances` loop (zero extra cost).

### 56.3 Robustness

- **Wire `chain-pruned` automatically**: don't rely on app layer. Subscribe to PXE's reorg event and
  call `rollbackToBlock` internally.
- **Partial sync failure resilience**: if `syncNewNoteAnnotations` crashes mid-way, the high-water
  mark isn't updated (correct — idempotent), but worth an explicit test.
- **Escrow log helper**: add `getEscrowRecipientEvent(escrowAddress, noteHashInner)` to automate
  paylink claim/refund event lookup instead of requiring the caller to provide it.

---

## 57. Roadmap

### 57.1 High priority (next sprint)

1. ~~**Receipt on-chain nullification**~~ — ✅ Done.
2. ~~**Fix `buildPaylinkCapsuleData` `l1BlockNumber: 0n` hardcode**~~ — ✅ Done
   (`L1BlockNumberSource` interface).
3. **Wire `chain-pruned` hook** — subscribe to PXE reorg events, auto-call `rollbackToBlock`.

### 57.2 Medium priority (paylink beta)

4. ~~**Update non-email paylink flavors to ObsidionToken**~~ — ✅ Done. PaylinkTwitter +
   PaylinkZKPName contracts use shared `paylink_note` lib. Claim services renamed and moved to
   `src/services/paylink/claimServices/`. Full happy-path + failure tests pass.
5. ~~**End-to-end paylink integration tests**~~ — ✅ Done. Twitter (3 happy + 4 failure) and
   zkPassport (3 happy + 4 failure) tests all pass.

### 57.3 Lower priority (hardening)

7. **`computeBalances` caching** — avoid redundant PXE queries between blocks.
8. **Batch annotation writes** in `syncNewNoteAnnotations` via `transactionAsync`.
9. ~~**Test coverage gaps (syncNewNoteAnnotations, phantom notes, conservation audit)**~~ — ✅ Done.
   12 new unit tests added. Remaining gaps: double-rollback, rollback boundary, `dumpStore`,
   `buildSupportExport`.
10. **`userId` domain separator** (`SEP_USER_ID` constant).
11. **`migratableBalance`** computation from deposit-annotated notes.

### 57.4 Deferred (production)

12. App Attest P256 — replace mock signer with Secure Enclave.
13. Enrollment verification — L1 portal `isEnrolledUser`.
14. Migration feature (Part IV of spec).
15. Backend receipt nullification service.
16. Multi-device sync.
17. Certificate pinning.

---
