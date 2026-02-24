import "fake-indexeddb/auto"

import { Fr } from "@aztec/foundation/curves/bn254"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { LocalLedgerDb } from "./LocalLedgerDb.js"
import { FakeDataSource } from "./dataSource.js"
import {
  buildReceiptPayload,
  computeSenderKeyHash,
  createMockP256Signer,
  pubKeyToHex,
  ecdsaSigToHex,
  signReceipt,
} from "./receiptCrypto.js"
import {
  AuthoritativeStatus,
  NoteLiveness,
  ProvenanceType,
  TransferVerificationStatus,
  VerificationStatus,
  type NoteFacts,
  type ReceiptRecord,
  type TransactionRecord,
} from "./types.js"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = createLogger("test:local-ledger")

/** Mock L1 block number used throughout unit tests. */
const MOCK_L1_BLOCK = 42n

/**
 * Build a signed receipt from a P256 signer + transfer parameters.
 */
async function buildSignedReceipt(opts: {
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  privateKey: Buffer
  publicKey: Buffer
  senderTpkMHash?: Fr
  l1BlockNumber?: bigint
}): Promise<ReceiptRecord> {
  const senderKeyHash = await computeSenderKeyHash(opts.publicKey)
  const senderTpkMHash = opts.senderTpkMHash ?? Fr.random()
  const l1BlockNumber = opts.l1BlockNumber ?? MOCK_L1_BLOCK

  const payload = buildReceiptPayload({
    noteHashInner: opts.noteHashInner,
    amount: opts.amount,
    recipientUserId: opts.recipientUserId,
    senderTpkMHash,
    senderKeyHash,
    l1BlockNumber,
  })

  const sig = await signReceipt(payload, opts.privateKey)

  return {
    noteHashInner: opts.noteHashInner.toString(),
    amount: opts.amount.toString(),
    recipientUserId: opts.recipientUserId.toString(),
    senderTpkMHash: senderTpkMHash.toString(),
    senderKeyHash: senderKeyHash.toString(),
    senderPubKeyHex: pubKeyToHex(opts.publicKey),
    ecdsaSigHex: ecdsaSigToHex(sig),
    l1BlockNumber: l1BlockNumber.toString(),
    verificationStatus: VerificationStatus.Pending,
  }
}

function makeNote(overrides: Partial<NoteFacts> & { noteIndex: bigint }): NoteFacts {
  return {
    noteHashInner: Fr.random().toString(),
    amount: 100n,
    l2BlockNumber: 1,
    status: NoteLiveness.Active,
    ...overrides,
  }
}

function makeTxRecord(overrides: Partial<TransactionRecord> & { recipientNoteHashInner: string }): TransactionRecord {
  return {
    txHash: Fr.random().toString(),
    inputNoteHashes: [],
    inputTotal: "100",
    transferAmount: "50",
    expectedChange: "50",
    status: TransferVerificationStatus.Pending,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("LocalLedgerDb", () => {
  let store: AztecIndexedDBStore
  let noteSource: FakeDataSource
  let db: LocalLedgerDb

  beforeEach(async () => {
    store = await AztecIndexedDBStore.open(logger, undefined, true)
    noteSource = new FakeDataSource()
    db = new LocalLedgerDb(store, noteSource)
  })

  afterEach(async () => {
    await store.delete()
  })

  // -----------------------------------------------------------------------
  // 1. Receipt-gated incoming note (happy path)
  // -----------------------------------------------------------------------
  it("marks a note authoritative after a valid P256-signed receipt", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 500n
    const recipientUserId = Fr.random()

    const note = makeNote({
      noteIndex: 1n,
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    // Before receipt: only uxSpendable
    const before = await db.computeBalances()
    expect(before.uxSpendable).toBe(500n)
    expect(before.authoritativeSpendable).toBe(0n)

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount,
      recipientUserId,
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await db.upsertReceipt(receipt)
    await db.markNoteAuthoritativeByReceipt({ noteIndex: 1n })

    const after = await db.computeBalances()
    expect(after.uxSpendable).toBe(500n)
    expect(after.authoritativeSpendable).toBe(500n)

    const annotation = await db.getAnnotation(noteHashInner.toString())
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)
  })

  // -----------------------------------------------------------------------
  // 2. ECDSA P256 signature verification failure
  // -----------------------------------------------------------------------
  it("rejects a receipt signed with the wrong key", async () => {
    const realSender = await createMockP256Signer()
    const wrongSender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 200n
    const recipientUserId = Fr.random()

    const note = makeNote({
      noteIndex: 2n,
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    // Sign with wrong key but claim real sender's public key
    const senderKeyHash = await computeSenderKeyHash(realSender.publicKey)
    const senderTpkMHash = Fr.random()
    const payload = buildReceiptPayload({
      noteHashInner,
      amount,
      recipientUserId,
      senderTpkMHash,
      senderKeyHash,
      l1BlockNumber: MOCK_L1_BLOCK,
    })
    const badSig = await signReceipt(payload, wrongSender.privateKey)

    const receipt: ReceiptRecord = {
      noteHashInner: noteHashInner.toString(),
      amount: amount.toString(),
      recipientUserId: recipientUserId.toString(),
      senderTpkMHash: senderTpkMHash.toString(),
      senderKeyHash: senderKeyHash.toString(),
      senderPubKeyHex: pubKeyToHex(realSender.publicKey),
      ecdsaSigHex: ecdsaSigToHex(badSig),
      l1BlockNumber: MOCK_L1_BLOCK.toString(),
      verificationStatus: VerificationStatus.Pending,
    }

    await db.upsertReceipt(receipt)
    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 2n }),
    ).rejects.toThrow("ECDSA P256 signature verification failed")

    const balances = await db.computeBalances()
    expect(balances.authoritativeSpendable).toBe(0n)
  })

  // -----------------------------------------------------------------------
  // 3. No receipt for note's noteHashInner
  // -----------------------------------------------------------------------
  it("rejects when no receipt exists for the note's noteHashInner", async () => {
    const sender = await createMockP256Signer()
    const receiptNoteHash = Fr.random()
    const actualNoteHash = Fr.random()
    const amount = 300n

    const note = makeNote({
      noteIndex: 3n,
      noteHashInner: actualNoteHash.toString(),
      amount,
    })
    noteSource.addNote(note)

    // Receipt stored under a *different* noteHashInner — won't be found
    const receipt = await buildSignedReceipt({
      noteHashInner: receiptNoteHash,
      amount,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await db.upsertReceipt(receipt)

    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 3n }),
    ).rejects.toThrow("Receipt not found")
  })

  // -----------------------------------------------------------------------
  // 4. Deposit note (caller intent)
  // -----------------------------------------------------------------------
  it("marks a deposit note as authoritative by caller intent", async () => {
    const note = makeNote({
      noteIndex: 4n,
      amount: 1000n,
    })
    noteSource.addNote(note)

    await db.markNoteAuthoritativeDeposit({ noteIndex: 4n })

    const annotation = await db.getAnnotation(note.noteHashInner)
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.Deposit)

    const balances = await db.computeBalances()
    expect(balances.uxSpendable).toBe(1000n)
    expect(balances.authoritativeSpendable).toBe(1000n)
  })

  // -----------------------------------------------------------------------
  // 5. Change note (with TransactionRecord accounting audit + hash match)
  // -----------------------------------------------------------------------
  it("marks a change note as authoritative with hash match and accounting audit", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()
    const inputNote = makeNote({
      noteIndex: 100n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Nullified,
      l2BlockNumber: 1,
    })
    noteSource.addNote(inputNote)

    const changeNote = makeNote({
      noteIndex: 5n,
      amount: 50n,
      l2BlockNumber: 2,
    })
    noteSource.addNote(changeNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "50",
      expectedChange: "50",
      changeNoteHashInner: changeNote.noteHashInner,
    })
    await db.recordOutgoingTransfer(record)
    await db.markNoteChangeNote({ noteIndex: 5n, recipientNoteHashInner })

    const annotation = await db.getAnnotation(changeNote.noteHashInner)
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)

    const txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Verified)
    expect(txRecord?.changeNoteHashInner).toBe(changeNote.noteHashInner)

    const balances = await db.computeBalances()
    expect(balances.authoritativeSpendable).toBe(50n)
  })

  // -----------------------------------------------------------------------
  // 6. receipt_id dedupe (idempotent upsert)
  // -----------------------------------------------------------------------
  it("upserts the same noteHashInner idempotently", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount: 100n,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })

    await db.upsertReceipt(receipt)
    await db.upsertReceipt(receipt)

    const stored = await db.getReceipt(noteHashInner.toString())
    expect(stored).toBeDefined()
    expect(stored!.noteHashInner).toBe(noteHashInner.toString())
  })

  // -----------------------------------------------------------------------
  // 7. Balance recomputation after nullification
  // -----------------------------------------------------------------------
  it("excludes nullified notes from both balance figures", async () => {
    const note1 = makeNote({ noteIndex: 10n, amount: 400n })
    const note2 = makeNote({ noteIndex: 11n, amount: 600n })
    noteSource.addNote(note1)
    noteSource.addNote(note2)

    await db.markNoteAuthoritativeDeposit({ noteIndex: 10n })
    await db.markNoteAuthoritativeDeposit({ noteIndex: 11n })

    const before = await db.computeBalances()
    expect(before.uxSpendable).toBe(1000n)
    expect(before.authoritativeSpendable).toBe(1000n)

    // Nullify note 10
    noteSource.nullifyNote(10n)

    const after = await db.computeBalances()
    expect(after.uxSpendable).toBe(600n)
    expect(after.authoritativeSpendable).toBe(600n)
  })

  // -----------------------------------------------------------------------
  // 8. Un-annotated notes
  // -----------------------------------------------------------------------
  it("counts un-annotated notes in uxSpendable but not authoritativeSpendable", async () => {
    const annotated = makeNote({ noteIndex: 20n, amount: 300n })
    const unannotated = makeNote({ noteIndex: 21n, amount: 700n })
    noteSource.addNote(annotated)
    noteSource.addNote(unannotated)

    await db.markNoteAuthoritativeDeposit({ noteIndex: 20n })

    const balances = await db.computeBalances()
    expect(balances.uxSpendable).toBe(1000n)
    expect(balances.authoritativeSpendable).toBe(300n)
  })

  // -----------------------------------------------------------------------
  // 9. recipientUserId mismatch
  // -----------------------------------------------------------------------
  it("rejects receipt targeting a different recipient", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n
    const wrongRecipient = Fr.random()
    const myUserId = Fr.random()

    const note = makeNote({
      noteIndex: 30n,
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount,
      recipientUserId: wrongRecipient,
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })

    const scopedDb = new LocalLedgerDb(store, noteSource, {
      recipientUserId: myUserId.toString(),
    })
    await scopedDb.upsertReceipt(receipt)

    await expect(
      scopedDb.markNoteAuthoritativeByReceipt({ noteIndex: 30n }),
    ).rejects.toThrow("recipientUserId mismatch")
  })

  // -----------------------------------------------------------------------
  // 10. Amount mismatch
  // -----------------------------------------------------------------------
  it("rejects receipt when amount does not match note", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()

    const note = makeNote({
      noteIndex: 31n,
      noteHashInner: noteHashInner.toString(),
      amount: 300n,
    })
    noteSource.addNote(note)

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount: 500n,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await db.upsertReceipt(receipt)

    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 31n }),
    ).rejects.toThrow("Amount mismatch")
  })

  // -----------------------------------------------------------------------
  // 11. senderKeyHash inconsistency (pubkey doesn't match claimed hash)
  // -----------------------------------------------------------------------
  it("rejects receipt with inconsistent senderKeyHash", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n
    const recipientUserId = Fr.random()
    const fakeSenderKeyHash = Fr.random()
    const senderTpkMHash = Fr.random()

    const note = makeNote({
      noteIndex: 32n,
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    // Sign a payload with the fake senderKeyHash so the ECDSA sig is valid
    const payload = buildReceiptPayload({
      noteHashInner,
      amount,
      recipientUserId,
      senderTpkMHash,
      senderKeyHash: fakeSenderKeyHash,
      l1BlockNumber: MOCK_L1_BLOCK,
    })
    const sig = await signReceipt(payload, sender.privateKey)

    const receipt: ReceiptRecord = {
      noteHashInner: noteHashInner.toString(),
      amount: amount.toString(),
      recipientUserId: recipientUserId.toString(),
      senderTpkMHash: senderTpkMHash.toString(),
      senderKeyHash: fakeSenderKeyHash.toString(),
      senderPubKeyHex: pubKeyToHex(sender.publicKey),
      ecdsaSigHex: ecdsaSigToHex(sig),
      l1BlockNumber: MOCK_L1_BLOCK.toString(),
      verificationStatus: VerificationStatus.Pending,
    }

    await db.upsertReceipt(receipt)

    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 32n }),
    ).rejects.toThrow("pubkey ↔ senderKeyHash consistency check failed")
  })

  // -----------------------------------------------------------------------
  // 12-13. (removed) receiptId cross-validation and replay guard are no
  //        longer needed — receipts are keyed by noteHashInner (1:1 by
  //        construction), so replay is structurally impossible.
  // -----------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // 14. Receipt not found
  // -----------------------------------------------------------------------
  it("throws when receipt does not exist", async () => {
    const note = makeNote({ noteIndex: 36n })
    noteSource.addNote(note)

    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 36n }),
    ).rejects.toThrow("Receipt not found")
  })

  // -----------------------------------------------------------------------
  // 15. Note not found
  // -----------------------------------------------------------------------
  it("throws when note does not exist in NoteSource", async () => {
    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 999n }),
    ).rejects.toThrow("Note not found in NoteSource")
  })

  // -----------------------------------------------------------------------
  // 16. Already-annotated note (different provenance → reject)
  // -----------------------------------------------------------------------
  it("rejects annotating a note that already has a non-receipt annotation", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n

    const note = makeNote({
      noteIndex: 37n,
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    // First: mark as deposit
    await db.markNoteAuthoritativeDeposit({ noteIndex: 37n })

    // Now try receipt annotation — should fail because it's already annotated as deposit
    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await db.upsertReceipt(receipt)

    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 37n }),
    ).rejects.toThrow("Note already annotated")
  })

  // -----------------------------------------------------------------------
  // 17. Idempotent re-annotation (same receipt provenance → no-op)
  // -----------------------------------------------------------------------
  it("silently succeeds when re-annotating the same note with receipt provenance", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n

    const note = makeNote({
      noteIndex: 38n,
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await db.upsertReceipt(receipt)

    await db.markNoteAuthoritativeByReceipt({ noteIndex: 38n })

    // Second call is idempotent (same noteHashInner, already receipt-annotated)
    await expect(
      db.markNoteAuthoritativeByReceipt({ noteIndex: 38n }),
    ).resolves.toBeUndefined()
  })

  // =======================================================================
  // Reorg handling
  // =======================================================================

  // -----------------------------------------------------------------------
  // 18. rollbackToBlock deletes annotations above cutoff
  // -----------------------------------------------------------------------
  it("rollbackToBlock deletes annotations above the cutoff", async () => {
    const noteA = makeNote({ noteIndex: 50n, amount: 100n, l2BlockNumber: 5 })
    const noteB = makeNote({ noteIndex: 51n, amount: 200n, l2BlockNumber: 10 })
    noteSource.addNote(noteA)
    noteSource.addNote(noteB)

    await db.markNoteAuthoritativeDeposit({ noteIndex: 50n })
    await db.markNoteAuthoritativeDeposit({ noteIndex: 51n })

    expect(await db.getAnnotation(noteA.noteHashInner)).toBeDefined()
    expect(await db.getAnnotation(noteB.noteHashInner)).toBeDefined()

    await db.rollbackToBlock(7)

    expect(await db.getAnnotation(noteA.noteHashInner)).toBeDefined()
    expect(await db.getAnnotation(noteB.noteHashInner)).toBeUndefined()
  })

  // -----------------------------------------------------------------------
  // 19. Re-annotation after rollback succeeds
  // -----------------------------------------------------------------------
  it("re-annotation succeeds after rollback + note reappears at new index", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 250n

    const note = makeNote({
      noteIndex: 60n,
      noteHashInner: noteHashInner.toString(),
      amount,
      l2BlockNumber: 8,
    })
    noteSource.addNote(note)

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await db.upsertReceipt(receipt)
    await db.markNoteAuthoritativeByReceipt({ noteIndex: 60n })

    expect(await db.getAnnotation(noteHashInner.toString())).toBeDefined()

    // Reorg to block 7: PXE deletes the note, ledger rolls back
    noteSource.removeNote(60n)
    await db.rollbackToBlock(7)

    expect(await db.getAnnotation(noteHashInner.toString())).toBeUndefined()

    // Note reappears at new index on the new chain (same tx re-included)
    const reappearedNote = makeNote({
      noteIndex: 99n,
      noteHashInner: noteHashInner.toString(),
      amount,
      l2BlockNumber: 9,
    })
    noteSource.addNote(reappearedNote)

    // Re-annotation should succeed
    await db.markNoteAuthoritativeByReceipt({ noteIndex: 99n })

    const ann = await db.getAnnotation(noteHashInner.toString())
    expect(ann?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(ann?.decidedAtCheckpoint).toBe(9)
  })

  // -----------------------------------------------------------------------
  // 20. Consecutive rollbacks
  // -----------------------------------------------------------------------
  it("consecutive rollbacks correctly narrow surviving annotations", async () => {
    const noteA = makeNote({ noteIndex: 70n, amount: 100n, l2BlockNumber: 3 })
    const noteB = makeNote({ noteIndex: 71n, amount: 200n, l2BlockNumber: 8 })
    const noteC = makeNote({ noteIndex: 72n, amount: 300n, l2BlockNumber: 10 })
    noteSource.addNote(noteA)
    noteSource.addNote(noteB)
    noteSource.addNote(noteC)

    await db.markNoteAuthoritativeDeposit({ noteIndex: 70n })
    await db.markNoteAuthoritativeDeposit({ noteIndex: 71n })
    await db.markNoteAuthoritativeDeposit({ noteIndex: 72n })

    // First reorg to block 7
    noteSource.simulateReorg(7)
    await db.rollbackToBlock(7)

    expect(await db.getAnnotation(noteA.noteHashInner)).toBeDefined()
    expect(await db.getAnnotation(noteB.noteHashInner)).toBeUndefined()
    expect(await db.getAnnotation(noteC.noteHashInner)).toBeUndefined()

    // Second reorg to block 4
    noteSource.simulateReorg(4)
    await db.rollbackToBlock(4)

    expect(await db.getAnnotation(noteA.noteHashInner)).toBeDefined()

    const bal = await db.computeBalances()
    expect(bal.uxSpendable).toBe(100n)
    expect(bal.authoritativeSpendable).toBe(100n)
  })

  // -----------------------------------------------------------------------
  // 21. Un-nullified note retains annotation after reorg
  // -----------------------------------------------------------------------
  it("un-nullified note retains its annotation after reorg", async () => {
    const note = makeNote({
      noteIndex: 80n,
      amount: 500n,
      l2BlockNumber: 3,
    })
    noteSource.addNote(note)
    await db.markNoteAuthoritativeDeposit({ noteIndex: 80n })

    // Note nullified at block 8
    noteSource.nullifyNote(80n)

    const midBal = await db.computeBalances()
    expect(midBal.authoritativeSpendable).toBe(0n)

    // Reorg to block 5 un-nullifies it
    noteSource.reactivateNote(80n)
    await db.rollbackToBlock(5)

    // Annotation at block 3 survives
    const ann = await db.getAnnotation(note.noteHashInner)
    expect(ann).toBeDefined()
    expect(ann!.decidedAtCheckpoint).toBe(3)

    const bal = await db.computeBalances()
    expect(bal.uxSpendable).toBe(500n)
    expect(bal.authoritativeSpendable).toBe(500n)
  })

  // -----------------------------------------------------------------------
  // 22. computeBalances reflects reorg (noteHashInner lookup survives)
  // -----------------------------------------------------------------------
  it("computeBalances works after note reappears at new index (same hash)", async () => {
    const noteHash = Fr.random().toString()
    const note = makeNote({
      noteIndex: 90n,
      noteHashInner: noteHash,
      amount: 777n,
      l2BlockNumber: 6,
    })
    noteSource.addNote(note)
    await db.markNoteAuthoritativeDeposit({ noteIndex: 90n })

    // Note reappears at new index (simulating reorg re-inclusion without
    // rollbackToBlock — the annotation at noteHashInner is self-healing)
    noteSource.removeNote(90n)
    const reappeared = makeNote({
      noteIndex: 91n,
      noteHashInner: noteHash,
      amount: 777n,
      l2BlockNumber: 7,
    })
    noteSource.addNote(reappeared)

    const bal = await db.computeBalances()
    expect(bal.uxSpendable).toBe(777n)
    expect(bal.authoritativeSpendable).toBe(777n)
  })

  // -----------------------------------------------------------------------
  // 23. Receipts survive rollback
  // -----------------------------------------------------------------------
  it("receipts are not deleted by rollbackToBlock", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount: 100n,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await db.upsertReceipt(receipt)

    await db.rollbackToBlock(0)

    const stored = await db.getReceipt(noteHashInner.toString())
    expect(stored).toBeDefined()
    expect(stored!.noteHashInner).toBe(noteHashInner.toString())
  })

  // =======================================================================
  // Change note verification — new tests
  // =======================================================================

  // -----------------------------------------------------------------------
  // 24. Change note with wrong amount rejected
  // -----------------------------------------------------------------------
  it("rejects change note when amount does not match expected change", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const changeNote = makeNote({
      noteIndex: 200n,
      amount: 100n,
    })
    noteSource.addNote(changeNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      expectedChange: "50",
    })
    await db.recordOutgoingTransfer(record)

    await expect(
      db.markNoteChangeNote({ noteIndex: 200n, recipientNoteHashInner }),
    ).rejects.toThrow("Change amount mismatch")
  })

  // -----------------------------------------------------------------------
  // 25. Change note without tracked transaction rejected
  // -----------------------------------------------------------------------
  it("rejects change note when no transaction record exists", async () => {
    const changeNote = makeNote({
      noteIndex: 201n,
      amount: 50n,
    })
    noteSource.addNote(changeNote)

    await expect(
      db.markNoteChangeNote({ noteIndex: 201n, recipientNoteHashInner: Fr.random().toString() }),
    ).rejects.toThrow("Transaction record not found")
  })

  // -----------------------------------------------------------------------
  // 26. (removed) receipt_id=0 check no longer applies — UintNote has no receipt_id
  // -----------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // 27. Input notes not nullified → rejection
  // -----------------------------------------------------------------------
  it("rejects change note when input notes are not nullified", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()

    const inputNote = makeNote({
      noteIndex: 203n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Active,
    })
    noteSource.addNote(inputNote)

    const changeNote = makeNote({
      noteIndex: 204n,
      amount: 50n,
    })
    noteSource.addNote(changeNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "50",
      expectedChange: "50",
    })
    await db.recordOutgoingTransfer(record)

    await expect(
      db.markNoteChangeNote({ noteIndex: 204n, recipientNoteHashInner }),
    ).rejects.toThrow("Input note not nullified")
  })

  // -----------------------------------------------------------------------
  // 28. computeBalances dedup — same noteHashInner counted once
  // -----------------------------------------------------------------------
  it("deduplicates noteHashInner in authoritativeSpendable", async () => {
    const sharedHash = Fr.random().toString()
    const note1 = makeNote({
      noteIndex: 210n,
      noteHashInner: sharedHash,
      amount: 500n,
    })
    const note2 = makeNote({
      noteIndex: 211n,
      noteHashInner: sharedHash,
      amount: 500n,
    })
    noteSource.addNote(note1)
    noteSource.addNote(note2)

    await db.markNoteAuthoritativeDeposit({ noteIndex: 210n })

    const balances = await db.computeBalances()
    expect(balances.uxSpendable).toBe(1000n)
    expect(balances.authoritativeSpendable).toBe(500n)
  })

  // =======================================================================
  // Reconciliation
  // =======================================================================

  // -----------------------------------------------------------------------
  // 29. reconcilePendingTransfers happy path (hash-match)
  // -----------------------------------------------------------------------
  it("reconcilePendingTransfers verifies a matching change note via hash", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()
    const inputNote = makeNote({
      noteIndex: 220n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Nullified,
    })
    noteSource.addNote(inputNote)

    const changeNote = makeNote({
      noteIndex: 221n,
      amount: 50n,
      l2BlockNumber: 5,
    })
    noteSource.addNote(changeNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "50",
      expectedChange: "50",
      changeNoteHashInner: changeNote.noteHashInner,
    })
    await db.recordOutgoingTransfer(record)

    const result = await db.reconcilePendingTransfers()
    expect(result.verified).toBe(1)
    expect(result.stillPending).toBe(0)
    expect(result.failed).toBe(0)

    const annotation = await db.getAnnotation(changeNote.noteHashInner)
    expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)

    const txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Verified)
  })

  // -----------------------------------------------------------------------
  // 30. reconcilePendingTransfers — no match yet (hash present but note absent)
  // -----------------------------------------------------------------------
  it("reconcilePendingTransfers leaves record pending when hash-matched note is absent", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const record = makeTxRecord({
      recipientNoteHashInner,
      expectedChange: "50",
      changeNoteHashInner: Fr.random().toString(),
    })
    await db.recordOutgoingTransfer(record)

    const result = await db.reconcilePendingTransfers()
    expect(result.verified).toBe(0)
    expect(result.stillPending).toBe(1)

    const txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Pending)
  })

  // =======================================================================
  // Reorg handling for transaction records
  // =======================================================================

  // -----------------------------------------------------------------------
  // 31. rollbackToBlock resets verified transaction records
  // -----------------------------------------------------------------------
  it("rollbackToBlock resets verified records but preserves precomputed changeNoteHashInner", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()
    const inputNote = makeNote({
      noteIndex: 230n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Nullified,
      l2BlockNumber: 3,
    })
    noteSource.addNote(inputNote)

    const changeNote = makeNote({
      noteIndex: 231n,
      amount: 50n,
      l2BlockNumber: 5,
    })
    noteSource.addNote(changeNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "50",
      expectedChange: "50",
      changeNoteHashInner: changeNote.noteHashInner,
    })
    await db.recordOutgoingTransfer(record)
    await db.markNoteChangeNote({ noteIndex: 231n, recipientNoteHashInner })

    let txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Verified)
    expect(txRecord?.verifiedAtBlock).toBe(5)

    await db.rollbackToBlock(3)

    txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Pending)
    expect(txRecord?.changeNoteHashInner).toBe(changeNote.noteHashInner)
    expect(txRecord?.verifiedAtBlock).toBeUndefined()

    const annotation = await db.getAnnotation(changeNote.noteHashInner)
    expect(annotation).toBeUndefined()
  })

  // -----------------------------------------------------------------------
  // 32. Re-verification after reorg via reconcile
  // -----------------------------------------------------------------------
  it("re-verifies change note after reorg via reconcilePendingTransfers", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()

    const inputNote = makeNote({
      noteIndex: 240n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Nullified,
      l2BlockNumber: 3,
    })
    noteSource.addNote(inputNote)

    const changeNote = makeNote({
      noteIndex: 241n,
      amount: 50n,
      l2BlockNumber: 5,
    })
    noteSource.addNote(changeNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "50",
      expectedChange: "50",
      changeNoteHashInner: changeNote.noteHashInner,
    })
    await db.recordOutgoingTransfer(record)
    await db.markNoteChangeNote({ noteIndex: 241n, recipientNoteHashInner })

    // Simulate reorg: PXE deletes the change note, rollback resets record
    noteSource.removeNote(241n)
    await db.rollbackToBlock(3)

    // Note reappears on new chain at different index
    const reappearedChange = makeNote({
      noteIndex: 242n,
      noteHashInner: changeNote.noteHashInner,
      amount: 50n,
      l2BlockNumber: 6,
    })
    noteSource.addNote(reappearedChange)

    const result = await db.reconcilePendingTransfers()
    expect(result.verified).toBe(1)

    const txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Verified)
    expect(txRecord?.verifiedAtBlock).toBe(6)

    const annotation = await db.getAnnotation(changeNote.noteHashInner)
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
  })

  // -----------------------------------------------------------------------
  // 33. Transaction records survive rollbackToBlock (like receipts)
  // -----------------------------------------------------------------------
  it("transaction records are not deleted by rollbackToBlock", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const record = makeTxRecord({ recipientNoteHashInner })
    await db.recordOutgoingTransfer(record)

    await db.rollbackToBlock(0)

    const stored = await db.getTransactionRecord(recipientNoteHashInner)
    expect(stored).toBeDefined()
    expect(stored!.recipientNoteHashInner).toBe(recipientNoteHashInner)
  })

  // =======================================================================
  // Change note hash-match and zero-change
  // =======================================================================

  // -----------------------------------------------------------------------
  // 34. Change note hash mismatch → rejection
  // -----------------------------------------------------------------------
  it("rejects change note when noteHashInner does not match precomputed hash", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const changeNote = makeNote({
      noteIndex: 250n,
      amount: 50n,
    })
    noteSource.addNote(changeNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      expectedChange: "50",
      changeNoteHashInner: Fr.random().toString(),
    })
    await db.recordOutgoingTransfer(record)

    await expect(
      db.markNoteChangeNote({ noteIndex: 250n, recipientNoteHashInner }),
    ).rejects.toThrow("Change note hash mismatch")
  })

  // -----------------------------------------------------------------------
  // 35. Zero-change happy path via reconcile
  // -----------------------------------------------------------------------
  it("reconcilePendingTransfers auto-verifies zero-change record when inputs are nullified", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()
    const inputNote = makeNote({
      noteIndex: 260n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Nullified,
      l2BlockNumber: 4,
    })
    noteSource.addNote(inputNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "100",
      expectedChange: "0",
    })
    await db.recordOutgoingTransfer(record)

    const result = await db.reconcilePendingTransfers()
    expect(result.verified).toBe(1)
    expect(result.stillPending).toBe(0)
    expect(result.failed).toBe(0)

    const txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Verified)
    expect(txRecord?.verifiedAtBlock).toBe(4)
  })

  // -----------------------------------------------------------------------
  // 36. Zero-change stays pending when inputs are not yet nullified
  // -----------------------------------------------------------------------
  it("reconcilePendingTransfers leaves zero-change record pending when inputs are still active", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()
    const inputNote = makeNote({
      noteIndex: 270n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Active,
      l2BlockNumber: 4,
    })
    noteSource.addNote(inputNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "100",
      expectedChange: "0",
    })
    await db.recordOutgoingTransfer(record)

    const result = await db.reconcilePendingTransfers()
    expect(result.verified).toBe(0)
    expect(result.stillPending).toBe(1)

    const txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Pending)
  })

  // -----------------------------------------------------------------------
  // 37. Zero-change + reorg: rollback resets, re-verify via reconcile
  // -----------------------------------------------------------------------
  it("zero-change record re-verifies after reorg via reconcilePendingTransfers", async () => {
    const recipientNoteHashInner = Fr.random().toString()
    const inputHash = Fr.random().toString()
    const inputNote = makeNote({
      noteIndex: 280n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Nullified,
      l2BlockNumber: 5,
    })
    noteSource.addNote(inputNote)

    const record = makeTxRecord({
      recipientNoteHashInner,
      inputNoteHashes: [inputHash],
      inputTotal: "100",
      transferAmount: "100",
      expectedChange: "0",
    })
    await db.recordOutgoingTransfer(record)

    const r1 = await db.reconcilePendingTransfers()
    expect(r1.verified).toBe(1)

    let txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Verified)
    expect(txRecord?.verifiedAtBlock).toBe(5)

    // Reorg to block 3 — the verified zero-change record resets
    await db.rollbackToBlock(3)

    txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Pending)

    // Input re-nullified on new chain at block 6
    noteSource.removeNote(280n)
    const reappearedInput = makeNote({
      noteIndex: 281n,
      noteHashInner: inputHash,
      amount: 100n,
      status: NoteLiveness.Nullified,
      l2BlockNumber: 6,
    })
    noteSource.addNote(reappearedInput)

    const r2 = await db.reconcilePendingTransfers()
    expect(r2.verified).toBe(1)

    txRecord = await db.getTransactionRecord(recipientNoteHashInner)
    expect(txRecord?.status).toBe(TransferVerificationStatus.Verified)
    expect(txRecord?.verifiedAtBlock).toBe(6)
  })
})
