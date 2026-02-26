# Reorg Handling: LocalLedgerDb Refactor Plan

Last updated: 2026-02-19

> **Status**: Plan. This document describes the required refactor for `LocalLedgerDb` to survive L2
> chain reorganizations. It covers the root cause of the current fragility, the proposed re-keying
> strategy, the `rollbackToBlock` API, and a walk-through of correctness under single and
> consecutive reorgs.

---

## 0. Abstract

The current `LocalLedgerDb` keys `NoteAnnotation` records by `noteIndex` (the global note-hash-tree
leaf index from PXE). During a reorg, PXE deletes notes created after the prune point and
un-nullifies notes nullified after it. When the same transaction is later re-included on the winning
chain, the resulting note gets a **new `noteIndex`** (different tree position). The old annotation
becomes orphaned and the replay guard permanently blocks re-annotation.

The fix is to re-key annotations by `noteHashInner` — a value derived deterministically from the
note preimage (value, receipt_id, owner, storage_slot, randomness), all of which are caller-provided
and therefore identical across re-inclusions of the same transaction. Combined with a
`rollbackToBlock(N)` cleanup method, this makes the annotation layer fully reorg-resilient.

---

## 1. Problem statement

### 1.1 How PXE handles reorgs

When the PXE synchronizer receives a `chain-pruned` event at block `N`:

```
synchronizer.ts → case 'chain-pruned':
  noteDataProvider.rollbackNotesAndNullifiers(N, lastSynchedBlockNumber)
  taggingDataProvider.resetNoteSyncData()
```

Specifically:

1. **Un-nullify**: notes whose nullification occurred in blocks `> N` are moved from the nullified
   store back to the active store. Their `noteIndex` is unchanged (the note was already in the tree
   before the reorg point).
2. **Delete**: active notes created in blocks `> N` are permanently removed from the PXE note store.
   Their `noteIndex` slots are gone.
3. **Reset tags**: all note tagging indexes are cleared, forcing a full tag resync on the new chain.

After rollback, PXE resumes syncing from block `N + 1` on the new chain.

### 1.2 What breaks in LocalLedgerDb today

| Scenario                                      | What happens                               | Impact                                                               |
| --------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------- |
| Note deleted (block > N, not re-included)     | Annotation at old `noteIndex` is orphaned  | Stale data, replay guard contamination                               |
| Note re-included at new `noteIndex`           | Old annotation doesn't match new index     | Note loses authoritative status                                      |
| Re-annotation attempted with same `receiptId` | Replay guard finds old orphaned annotation | Permanently blocked — legitimate note can never become authoritative |
| Note un-nullified (nullification was > N)     | Annotation at same `noteIndex` survives    | Correct by accident, but `decidedAtCheckpoint` may be stale          |

The critical bug is the third row: after a reorg, a legitimate note is permanently locked out of
authoritative status because the replay guard sees a stale annotation bound to the same `receiptId`
at a now-deleted `noteIndex`.

---

## 2. Key insight: `noteHashInner` is reorg-stable

The inner note hash is computed as:

```
noteHashInner = poseidon2_hash_with_separator(
  [value, receipt_id, owner, storage_slot, randomness],
  GENERATOR_INDEX__NOTE_HASH
)
```

All five inputs are **caller-determined** (embedded in the transaction bytes), not
sequencer-determined or tree-position-dependent. Private function execution happens client-side and
the proof is included in the tx as-is — the sequencer does not re-execute.

Therefore: same tx bytes → same note preimage → same `noteHashInner`, regardless of which block the
tx lands in.

| Property                           | `noteIndex`                | `noteHashInner`                                    |
| ---------------------------------- | -------------------------- | -------------------------------------------------- |
| Reorg-stable (same tx re-included) | No — tree position changes | Yes — same preimage → same hash                    |
| Unique                             | Yes (tree leaf)            | Practically yes (includes per-note random `Field`) |
| Available from PXE                 | `NoteDao.index`            | `NoteDao.noteHash`                                 |
| Works for all note types           | Yes                        | Yes (change notes have unique randomness too)      |

Collision probability for `noteHashInner` is ~2^{-254} (receipt_id and randomness are independent
random fields).

---

## 3. Refactor: re-key annotations by `noteHashInner`

### 3.1 types.ts

**`NoteAnnotation`** changes:

```typescript
// Before
interface NoteAnnotation {
  noteIndex: string // primary key (bigint → string)
  noteHashInner: string
  receiptId: string
  authoritativeStatus: AuthoritativeStatus
  provenanceType: ProvenanceType
  decidedAtCheckpoint?: number // optional
}

// After
interface NoteAnnotation {
  noteHashInner: string // primary key (reorg-stable)
  receiptId: string
  authoritativeStatus: AuthoritativeStatus
  provenanceType: ProvenanceType
  decidedAtCheckpoint: number // required — rollback boundary
  noteIndex?: string // debug metadata, may be stale after reorg
}
```

Key changes:

- `noteHashInner` becomes the semantic primary key (was `noteIndex`).
- `decidedAtCheckpoint` becomes **required** (was optional) — it's the `l2BlockNumber` of the note
  from PXE, used by `rollbackToBlock` to decide what to prune.
- `noteIndex` becomes optional debug-only metadata. It's informational and may be stale after a
  reorg.

Zod schema updated accordingly (`decidedAtCheckpoint: z.number()` without `.optional()`).

**`ReceiptRecord`**: no changes. Receipts are reorg-independent signed artifacts.

**`NoteFacts`**: no changes. It already exposes `noteHashInner: string`.

### 3.2 LocalLedgerDb.ts — key function

```typescript
// Before
function noteKey(noteIndex: bigint): string {
  return noteIndex.toString()
}

// After
function annotationKey(noteHashInner: string): string {
  return noteHashInner
}
```

All `this.annotations.getAsync(noteKey(noteIndex))` calls become
`this.annotations.getAsync(annotationKey(note.noteHashInner))`.

### 3.3 LocalLedgerDb.ts — `rollbackToBlock(blockNumber)`

New method. Called synchronously with PXE's `chain-pruned` handler.

```typescript
async rollbackToBlock(blockNumber: number): Promise<void> {
  await this.store.transactionAsync(async () => {
    for await (const [key, ann] of this.annotations.entriesAsync()) {
      if (ann.decidedAtCheckpoint > blockNumber) {
        await this.annotations.delete(key)
      }
    }

    // Reset verified TransactionRecords above cutoff back to pending.
    // changeNoteHashInner is preserved — it is a deterministic precomputation
    // (derived from shared noteRandomness + sender address), not chain state.
    for await (const [key, record] of this.transactions.entriesAsync()) {
      if (record.status === "verified" && record.verifiedAtBlock > blockNumber) {
        record.status = "pending"
        record.verifiedAtBlock = undefined
        // changeNoteHashInner is NOT cleared — it enables hash-based
        // re-matching in reconcilePendingTransfers after re-sync.
      }
    }
  })
  // Receipts and transaction records are NOT deleted — they're pre-chain metadata.
}
```

**Why delete despite `noteHashInner` stability?** Even though re-included txs produce the same
`noteHashInner` (making annotations self-healing), we still clean up because:

1. Notes that are **never** re-included leave orphaned annotations. Cleanup prevents replay guard
   contamination.
2. `decidedAtCheckpoint` on a surviving annotation would be stale if the tx is later re-included at
   a different block number. Deleting and re-annotating produces a fresh, accurate checkpoint.
3. Explicit cleanup aligns with the user's requirement: "notes created after N should be
   removed/unannotated."

### 3.4 LocalLedgerDb.ts — `markNoteAuthoritativeByReceipt` updates

Three changes to the validation flow:

**a) Already-annotated guard: re-keyed + idempotent**

```typescript
// Before
const existing = await this.annotations.getAsync(noteKey(args.noteIndex))
if (existing) {
  throw new Error(`Note already annotated: ...`)
}

// After
const existing = await this.annotations.getAsync(annotationKey(note.noteHashInner))
if (existing) {
  // Idempotent: if the existing annotation matches this receipt, it's a
  // post-reorg re-annotation of the same note. No-op.
  if (existing.receiptId === args.receiptId) {
    return
  }
  throw new Error(
    `Note already annotated: hash=${note.noteHashInner} provenance=${existing.provenanceType}`,
  )
}
```

Rationale: after a reorg, if `rollbackToBlock` was **not** called (e.g., hook missed), and the same
tx is re-included with the same `noteHashInner`, the old annotation is still valid. The idempotent
guard returns silently instead of throwing.

**b) Replay guard: re-keyed**

```typescript
// Before
for await (const [key, ann] of this.annotations.entriesAsync()) {
  if (ann.receiptId === args.receiptId && key !== noteKey(args.noteIndex)) {
    throw new Error(`Receipt already used: ...`)
  }
}

// After
for await (const [key, ann] of this.annotations.entriesAsync()) {
  if (ann.receiptId === args.receiptId && key !== annotationKey(note.noteHashInner)) {
    throw new Error(`Receipt already used: ...`)
  }
}
```

After `rollbackToBlock` cleans orphans, this guard won't trip on stale entries.

**c) Annotation write: re-keyed**

```typescript
const annotation: NoteAnnotation = {
  noteHashInner: note.noteHashInner,
  receiptId: args.receiptId,
  authoritativeStatus: AuthoritativeStatus.Authoritative,
  provenanceType: ProvenanceType.Receipt,
  decidedAtCheckpoint: note.l2BlockNumber,
  noteIndex: note.noteIndex.toString(), // debug metadata
}

await this.store.transactionAsync(async () => {
  await this.annotations.set(annotationKey(note.noteHashInner), annotation)
})
```

### 3.5 LocalLedgerDb.ts — `markNoteAuthoritativeDeposit` and `markNoteChangeNote`

Same re-keying: write to `annotationKey(note.noteHashInner)` instead of `noteKey(args.noteIndex)`.

### 3.6 LocalLedgerDb.ts — `computeBalances()`

```typescript
// Before
const annotation = await this.annotations.getAsync(noteKey(note.noteIndex))

// After
const annotation = await this.annotations.getAsync(annotationKey(note.noteHashInner))
```

This is the primary win: after a reorg, the PXE note has a new `noteIndex` but the same
`noteHashInner`. The lookup still hits.

### 3.7 LocalLedgerDb.ts — `getAnnotation()` signature change

```typescript
// Before
async getAnnotation(noteIndex: bigint): Promise<NoteAnnotation | undefined>

// After
async getAnnotation(noteHashInner: string): Promise<NoteAnnotation | undefined>
```

### 3.8 FakeDataSource — reorg simulation helpers

Add methods for testing reorg scenarios:

```typescript
reactivateNote(noteIndex: bigint): void {
  const note = this.notes.find(n => n.noteIndex === noteIndex)
  if (note) note.status = NoteLiveness.Active
}

reappearNoteAtNewIndex(oldIndex: bigint, newIndex: bigint, newBlockNumber?: number): void {
  const note = this.notes.find(n => n.noteIndex === oldIndex)
  if (note) {
    note.noteIndex = newIndex
    if (newBlockNumber !== undefined) note.l2BlockNumber = newBlockNumber
  }
}
```

---

## 4. Integration: hooking into PXE's `chain-pruned` event

The `rollbackToBlock` method must be called **synchronously** with PXE's own rollback — i.e., in the
same `chain-pruned` event handler, before PXE begins re-syncing the new chain.

```
chain-pruned(N)
  → PXE: rollbackNotesAndNullifiers(N, lastSynced)
  → PXE: resetNoteSyncData()
  → LocalLedgerDb: rollbackToBlock(N)          ← new
  → PXE resumes sync from N+1 on new chain
```

If `LocalLedgerDb` doesn't have direct synchronizer access, the app layer must relay the event. The
critical invariant is: **`rollbackToBlock(N)` must execute before any re-annotation of notes from
the new chain.**

---

## 5. Correctness walk-through

### 5.1 Single reorg

Initial state: chain at block 10.

| Note | `noteHashInner` | Created at | `decidedAtCheckpoint` |
| ---- | --------------- | ---------- | --------------------- |
| P    | H_P             | 3          | 3                     |
| Q    | H_Q             | 8          | 8                     |
| R    | H_R             | 10         | 10                    |

**Reorg to block 7:**

1. PXE deletes notes Q (block 8) and R (block 10).
2. `rollbackToBlock(7)` deletes annotations at H_Q (8 > 7) and H_R (10 > 7).
3. Annotation at H_P (3 ≤ 7) survives.
4. Receipts for all three notes remain intact.

**PXE re-syncs:**

- Same tx that produced Q is re-included at block 9. Note Q' appears: new `noteIndex`, same
  `noteHashInner = H_Q`.
- App calls `markNoteAuthoritativeByReceipt(Q'.noteIndex, receiptId)`. No existing annotation at H_Q
  (was deleted). Replay guard clear. Annotation created at H_Q with `decidedAtCheckpoint = 9`.

**Result:** correct. H_P untouched, H_Q re-annotated, H_R gone (receipt unused).

### 5.2 Consecutive reorgs

Continuing from §5.1, chain now at block 9 with annotations at H_P (3) and H_Q (9).

**Second reorg to block 4:**

1. PXE deletes note Q' (block 9). Un-nullifies anything nullified after block 4.
2. `rollbackToBlock(4)` deletes annotation at H_Q (9 > 4).
3. Annotation at H_P (3 ≤ 4) survives.
4. Receipts still intact.

**PXE re-syncs again**, same or different chain.

**Result:** correct. Only H_P survives both reorgs. The monotonic property of `rollbackToBlock` —
calling it with decreasing block numbers — works because each call strictly subsumes the previous
one. `decidedAtCheckpoint > 4` is a superset of `decidedAtCheckpoint > 7`.

### 5.3 Reorg during annotation (race)

1. PXE re-syncs after first reorg, includes note at block 9. App annotates it
   (`decidedAtCheckpoint = 9`).
2. Before the app finishes processing, second reorg to block 6 arrives.
3. `rollbackToBlock(6)` deletes the just-written annotation (9 > 6).

**Result:** correct. The annotation was written for a note that no longer exists on the winning
chain. Cleanup is immediate.

### 5.4 Un-nullified notes

1. Note P created at block 3, annotated (`decidedAtCheckpoint = 3`).
2. Note P nullified (spent) at block 8.
3. Reorg to block 5.
4. PXE un-nullifies note P (nullification was at block 8 > 5).
5. `rollbackToBlock(5)`: annotation at H_P has `decidedAtCheckpoint = 3 ≤ 5` → survives.

**Result:** correct. Note P is back to active, annotation is intact. `computeBalances()` sees it as
active + authoritative. The un-nullification is handled purely by PXE; the local ledger's annotation
is unaffected because it was created before the reorg point.

### 5.5 Free-mint / double-spend prevention across reorgs

**Free-mint:** An attacker creates a fraudulent note with `noteHashInner = H_X`. For it to be
credited as authoritative, a receipt must exist where `receipt.noteHashInner == H_X`. The receipt's
ECDSA signature binds `noteHashInner` — the attacker cannot produce a valid signature without the
sender's P256 private key. Reorgs don't change this: receipt signatures are chain-independent.

**Double-spend (same receipt, two notes):** The replay guard ensures only one annotation per
`receiptId`. Even if notes appear and disappear across reorgs, `rollbackToBlock` cleans up stale
annotations before re-annotation. The guard is always evaluated against a clean state.

**Double-spend (receipt reuse after reorg):** A receipt's `noteHashInner` binding ensures it can
only match one specific note preimage. A different note (different value/randomness/recipient) has a
different `noteHashInner` and fails the binding check, regardless of `receiptId`.

---

## 6. Impact on existing tests

### 6.1 Unit tests (`LocalLedgerDb.test.ts`)

- All `noteIndex`-based test setup becomes `noteHashInner`-based.
- The `FakeDataSource` gains reorg simulation helpers.
- New test cases required:

| Test                                               | Description                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `rollbackToBlock deletes annotations above cutoff` | Annotate notes at blocks 5 and 10. Rollback to 7. Assert only block-5 annotation survives.                         |
| `re-annotation after rollback succeeds`            | Annotate note, rollback, re-add note at new index (same hash). Assert re-annotation succeeds.                      |
| `idempotent annotation on same noteHashInner`      | Skip rollback. Re-annotate same (hash, receiptId). Assert no error.                                                |
| `replay guard after rollback`                      | Annotate note A with receipt X. Rollback. Add note B (different hash) with receipt X. Assert replay guard rejects. |
| `consecutive rollbacks`                            | Annotate at blocks 3, 8, 10. Rollback to 7, then to 4. Assert only block-3 annotation survives.                    |
| `un-nullified note retains annotation`             | Annotate note at block 3. Simulate nullification + reorg un-nullification. Assert annotation intact.               |
| `computeBalances after reorg`                      | Annotate notes, rollback, verify balance reflects only surviving annotations.                                      |

### 6.2 Integration tests (`localLedgerIntegration.test.ts`)

- `getAnnotation(noteIndex)` calls change to `getAnnotation(noteHashInner)`.
- No reorg integration test in the sandbox (reorgs require manual chain manipulation). Reorg
  behavior is fully testable via `FakeDataSource` + `rollbackToBlock` in unit tests.

---

## 7. Migration from v1 annotations (if any exist)

If existing `LocalLedgerDb` instances have annotations keyed by `noteIndex`, a one-time migration is
needed:

1. Iterate all existing annotations.
2. For each, look up the corresponding note in PXE by `noteIndex` to obtain `noteHashInner`.
3. Re-insert the annotation under the new key (`noteHashInner`).
4. Delete the old `noteIndex`-keyed entry.
5. If the note no longer exists in PXE (already reorged away), discard the annotation.

This can be a lazy migration on first access or an eager migration at startup.

---

## 8. Summary of file changes

| File                                  | Change                                                                                                                      |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `types.ts`                            | `NoteAnnotation.noteIndex` → optional debug field; `decidedAtCheckpoint` required; key semantics shift to `noteHashInner`   |
| `LocalLedgerDb.ts`                    | Re-key annotations map; add `rollbackToBlock(N)`; idempotent already-annotated guard; `getAnnotation` takes `noteHashInner` |
| `dataSource.ts`                       | No structural change (`NoteFacts` already exposes `noteHashInner`)                                                          |
| `FakeDataSource` (in `dataSource.ts`) | Add `reactivateNote()`, `reappearNoteAtNewIndex()`                                                                          |
| `LocalLedgerDb.test.ts`               | Re-key test setup; add reorg test cases from §6.1                                                                           |
| `localLedgerIntegration.test.ts`      | Update `getAnnotation` calls                                                                                                |
| App init / sync layer                 | Hook `rollbackToBlock` into PXE `chain-pruned` event                                                                        |

---

## 9. Non-goals (explicit)

- **Receipt rollback**: receipts are never deleted during a reorg. They are signed artifacts whose
  validity is independent of chain state.
- **Garbage collection of orphaned receipts**: a receipt whose note was never re-included is inert.
  No cleanup is required for correctness; optional periodic GC may be added later for storage
  hygiene.
- **Multi-device reorg coordination**: out of scope. Each device's `LocalLedgerDb` handles reorgs
  independently.
- **L1 reorg handling**: L1 finality is assumed. L1 reorgs affecting deposit provenance are out of
  scope for this refactor.
