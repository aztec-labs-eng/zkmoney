import "fake-indexeddb/auto"

import { Fr } from "@aztec/foundation/curves/bn254"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { AttestedLedger } from "./attestedLedger.js"
import { FakeDataSource } from "./dataSource.js"
import {
  buildReceiptPayload,
  buildSenderChangePayload,
  computeSenderKeyHash,
  createMockP256Signer,
  pubKeyToHex,
  ecdsaSigToHex,
  signReceipt,
  type DecodedSenderChangeEvent,
} from "./receiptCrypto.js"
import {
  AuthoritativeStatus,
  NoteLiveness,
  ProvenanceType,
  VerificationStatus,
  type NoteFacts,
  type ReceiptRecord,
} from "./types.js"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = createLogger("test:local-ledger")

const MOCK_L1_BLOCK = 42n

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

async function buildSignedSenderChangeEvent(opts: {
  recipientNoteHashInner: Fr
  transferAmount: bigint
  noteRandomness: Fr
  privateKey: Buffer
  publicKey: Buffer
  senderTpkMHash?: Fr
  l1BlockNumber?: bigint
}): Promise<DecodedSenderChangeEvent> {
  const senderKeyHash = await computeSenderKeyHash(opts.publicKey)
  const senderTpkMHash = opts.senderTpkMHash ?? Fr.random()
  const l1BlockNumber = opts.l1BlockNumber ?? MOCK_L1_BLOCK

  const payload = buildSenderChangePayload({
    recipientNoteHashInner: opts.recipientNoteHashInner,
    transferAmount: opts.transferAmount,
    noteRandomness: opts.noteRandomness,
    senderTpkMHash,
    senderKeyHash,
    l1BlockNumber,
  })

  const sig = await signReceipt(payload, opts.privateKey)

  return {
    recipientNoteHashInner: opts.recipientNoteHashInner,
    transferAmount: opts.transferAmount,
    noteRandomness: opts.noteRandomness,
    senderTpkMHash,
    l1BlockNumber,
    senderPubKey: opts.publicKey,
    ecdsaSig: sig,
  }
}

function makeNote(overrides?: Partial<NoteFacts>): NoteFacts {
  return {
    noteHashInner: Fr.random().toString(),
    amount: 100n,
    l2BlockNumber: 1,
    status: NoteLiveness.Active,
    txHash: Fr.random().toString(),
    noteRandomness: Fr.random().toString(),
    siloedNullifier: Fr.random().toString(),
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("LocalLedgerDb", () => {
  let store: AztecIndexedDBStore
  let noteSource: FakeDataSource
  let ledger: AttestedLedger

  beforeEach(async () => {
    store = await AztecIndexedDBStore.open(logger, undefined, true)
    noteSource = new FakeDataSource()
    ledger = new AttestedLedger(store, noteSource)
  })

  afterEach(async () => {
    await store.delete()
  })

  // =======================================================================
  // Receipt-gated incoming note tests
  // =======================================================================

  it("marks a note authoritative after a valid P256-signed receipt", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 500n
    const recipientUserId = Fr.random()

    const note = makeNote({
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    const before = await ledger.computeBalances()
    expect(before.uxSpendable).toBe(500n)
    expect(before.authoritativeSpendable).toBe(0n)

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount,
      recipientUserId,
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await ledger.upsertReceipt(receipt)
    await ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner })

    const after = await ledger.computeBalances()
    expect(after.uxSpendable).toBe(500n)
    expect(after.authoritativeSpendable).toBe(500n)

    const annotation = await ledger.getAnnotation(noteHashInner.toString())
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)
  })

  it("rejects a receipt signed with the wrong key", async () => {
    const realSender = await createMockP256Signer()
    const wrongSender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 200n
    const recipientUserId = Fr.random()

    const note = makeNote({
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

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

    await ledger.upsertReceipt(receipt)
    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).rejects.toThrow("ECDSA P256 signature verification failed")

    const balances = await ledger.computeBalances()
    expect(balances.authoritativeSpendable).toBe(0n)
  })

  it("rejects when no receipt exists for the note's noteHashInner", async () => {
    const sender = await createMockP256Signer()
    const receiptNoteHash = Fr.random()
    const actualNoteHash = Fr.random()
    const amount = 300n

    const note = makeNote({
      noteHashInner: actualNoteHash.toString(),
      amount,
    })
    noteSource.addNote(note)

    const receipt = await buildSignedReceipt({
      noteHashInner: receiptNoteHash,
      amount,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await ledger.upsertReceipt(receipt)

    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).rejects.toThrow("Receipt not found")
  })

  it("marks a deposit note as authoritative by caller intent", async () => {
    const note = makeNote({ amount: 1000n })
    noteSource.addNote(note)

    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })

    const annotation = await ledger.getAnnotation(note.noteHashInner)
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.Deposit)

    const balances = await ledger.computeBalances()
    expect(balances.uxSpendable).toBe(1000n)
    expect(balances.authoritativeSpendable).toBe(1000n)
  })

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

    await ledger.upsertReceipt(receipt)
    await ledger.upsertReceipt(receipt)

    const stored = await ledger.getReceipt(noteHashInner.toString())
    expect(stored).toBeDefined()
    expect(stored!.noteHashInner).toBe(noteHashInner.toString())
  })

  it("excludes nullified notes from both balance figures", async () => {
    const note1 = makeNote({ amount: 400n })
    const note2 = makeNote({ amount: 600n })
    noteSource.addNote(note1)
    noteSource.addNote(note2)

    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note1.noteHashInner })
    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note2.noteHashInner })

    const before = await ledger.computeBalances()
    expect(before.uxSpendable).toBe(1000n)
    expect(before.authoritativeSpendable).toBe(1000n)

    noteSource.nullifyNote(note1.siloedNullifier)

    const after = await ledger.computeBalances()
    expect(after.uxSpendable).toBe(600n)
    expect(after.authoritativeSpendable).toBe(600n)
  })

  it("counts un-annotated notes in uxSpendable but not authoritativeSpendable", async () => {
    const annotated = makeNote({ amount: 300n })
    const unannotated = makeNote({ amount: 700n })
    noteSource.addNote(annotated)
    noteSource.addNote(unannotated)

    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: annotated.noteHashInner })

    const balances = await ledger.computeBalances()
    expect(balances.uxSpendable).toBe(1000n)
    expect(balances.authoritativeSpendable).toBe(300n)
  })

  it("rejects receipt targeting a different recipient", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n
    const wrongRecipient = Fr.random()
    const myUserId = Fr.random()

    const note = makeNote({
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

    const scopedDb = new AttestedLedger(store, noteSource, {
      recipientUserId: myUserId.toString(),
    })
    await scopedDb.upsertReceipt(receipt)

    await expect(
      scopedDb.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).rejects.toThrow("recipientUserId mismatch")
  })

  it("rejects receipt when amount does not match note", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()

    const note = makeNote({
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
    await ledger.upsertReceipt(receipt)

    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).rejects.toThrow("Amount mismatch")
  })

  it("rejects receipt with inconsistent senderKeyHash", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n
    const recipientUserId = Fr.random()
    const fakeSenderKeyHash = Fr.random()
    const senderTpkMHash = Fr.random()

    const note = makeNote({
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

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

    await ledger.upsertReceipt(receipt)

    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).rejects.toThrow("pubkey ↔ senderKeyHash consistency check failed")
  })

  it("throws when receipt does not exist", async () => {
    const note = makeNote()
    noteSource.addNote(note)

    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).rejects.toThrow("Receipt not found")
  })

  it("throws when note does not exist in NoteSource", async () => {
    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: "0xnonexistent" }),
    ).rejects.toThrow("Note not found in NoteSource")
  })

  it("rejects annotating a note that already has a non-receipt annotation", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n

    const note = makeNote({
      noteHashInner: noteHashInner.toString(),
      amount,
    })
    noteSource.addNote(note)

    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })

    const receipt = await buildSignedReceipt({
      noteHashInner,
      amount,
      recipientUserId: Fr.random(),
      privateKey: sender.privateKey,
      publicKey: sender.publicKey,
    })
    await ledger.upsertReceipt(receipt)

    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).rejects.toThrow("Note already annotated")
  })

  it("silently succeeds when re-annotating the same note with receipt provenance", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 100n

    const note = makeNote({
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
    await ledger.upsertReceipt(receipt)

    await ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner })

    await expect(
      ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner }),
    ).resolves.toBeUndefined()
  })

  it("deduplicates noteHashInner in authoritativeSpendable", async () => {
    const sharedHash = Fr.random().toString()
    const note1 = makeNote({ noteHashInner: sharedHash, amount: 500n })
    const note2 = makeNote({ noteHashInner: sharedHash, amount: 500n })
    noteSource.addNote(note1)
    noteSource.addNote(note2)

    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note1.noteHashInner })

    const balances = await ledger.computeBalances()
    expect(balances.uxSpendable).toBe(1000n)
    expect(balances.authoritativeSpendable).toBe(500n)
  })

  // =======================================================================
  // Reorg handling
  // =======================================================================

  it("rollbackToBlock deletes annotations above the cutoff", async () => {
    const noteA = makeNote({ amount: 100n, l2BlockNumber: 5 })
    const noteB = makeNote({ amount: 200n, l2BlockNumber: 10 })
    noteSource.addNote(noteA)
    noteSource.addNote(noteB)

    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: noteA.noteHashInner })
    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: noteB.noteHashInner })

    expect(await ledger.getAnnotation(noteA.noteHashInner)).toBeDefined()
    expect(await ledger.getAnnotation(noteB.noteHashInner)).toBeDefined()

    await ledger.rollbackToBlock(7)

    expect(await ledger.getAnnotation(noteA.noteHashInner)).toBeDefined()
    expect(await ledger.getAnnotation(noteB.noteHashInner)).toBeUndefined()
  })

  it("re-annotation succeeds after rollback + note reappears at new index", async () => {
    const sender = await createMockP256Signer()
    const noteHashInner = Fr.random()
    const amount = 250n

    const note = makeNote({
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
    await ledger.upsertReceipt(receipt)
    await ledger.markNoteAuthoritativeByReceipt({ noteHashInner: note.noteHashInner })

    expect(await ledger.getAnnotation(noteHashInner.toString())).toBeDefined()

    noteSource.removeNote(note.siloedNullifier)
    await ledger.rollbackToBlock(7)

    expect(await ledger.getAnnotation(noteHashInner.toString())).toBeUndefined()

    const reappearedNote = makeNote({
      noteHashInner: noteHashInner.toString(),
      amount,
      l2BlockNumber: 9,
    })
    noteSource.addNote(reappearedNote)

    await ledger.markNoteAuthoritativeByReceipt({ noteHashInner: reappearedNote.noteHashInner })

    const ann = await ledger.getAnnotation(noteHashInner.toString())
    expect(ann?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(ann?.decidedAtL2Block).toBe(9)
  })

  it("consecutive rollbacks correctly narrow surviving annotations", async () => {
    const noteA = makeNote({ amount: 100n, l2BlockNumber: 3 })
    const noteB = makeNote({ amount: 200n, l2BlockNumber: 8 })
    const noteC = makeNote({ amount: 300n, l2BlockNumber: 10 })
    noteSource.addNote(noteA)
    noteSource.addNote(noteB)
    noteSource.addNote(noteC)

    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: noteA.noteHashInner })
    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: noteB.noteHashInner })
    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: noteC.noteHashInner })

    noteSource.simulateReorg(7)
    await ledger.rollbackToBlock(7)

    expect(await ledger.getAnnotation(noteA.noteHashInner)).toBeDefined()
    expect(await ledger.getAnnotation(noteB.noteHashInner)).toBeUndefined()
    expect(await ledger.getAnnotation(noteC.noteHashInner)).toBeUndefined()

    noteSource.simulateReorg(4)
    await ledger.rollbackToBlock(4)

    expect(await ledger.getAnnotation(noteA.noteHashInner)).toBeDefined()

    const bal = await ledger.computeBalances()
    expect(bal.uxSpendable).toBe(100n)
    expect(bal.authoritativeSpendable).toBe(100n)
  })

  it("un-nullified note retains its annotation after reorg", async () => {
    const note = makeNote({ amount: 500n, l2BlockNumber: 3 })
    noteSource.addNote(note)
    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })

    noteSource.nullifyNote(note.siloedNullifier)

    const midBal = await ledger.computeBalances()
    expect(midBal.authoritativeSpendable).toBe(0n)

    noteSource.reactivateNote(note.siloedNullifier)
    await ledger.rollbackToBlock(5)

    const ann = await ledger.getAnnotation(note.noteHashInner)
    expect(ann).toBeDefined()
    expect(ann!.decidedAtL2Block).toBe(3)

    const bal = await ledger.computeBalances()
    expect(bal.uxSpendable).toBe(500n)
    expect(bal.authoritativeSpendable).toBe(500n)
  })

  it("computeBalances works after note reappears at new index (same hash)", async () => {
    const noteHash = Fr.random().toString()
    const note = makeNote({
      noteHashInner: noteHash,
      amount: 777n,
      l2BlockNumber: 6,
    })
    noteSource.addNote(note)
    await ledger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })

    noteSource.removeNote(note.siloedNullifier)
    const reappeared = makeNote({
      noteHashInner: noteHash,
      amount: 777n,
      l2BlockNumber: 7,
    })
    noteSource.addNote(reappeared)

    const bal = await ledger.computeBalances()
    expect(bal.uxSpendable).toBe(777n)
    expect(bal.authoritativeSpendable).toBe(777n)
  })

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
    await ledger.upsertReceipt(receipt)

    await ledger.rollbackToBlock(0)

    const stored = await ledger.getReceipt(noteHashInner.toString())
    expect(stored).toBeDefined()
    expect(stored!.noteHashInner).toBe(noteHashInner.toString())
  })

  // =======================================================================
  // SenderChangeEvent-based change note annotation
  // =======================================================================

  describe("SenderChangeEvent change-note annotation", () => {
    it("annotates a change note via valid sender-change event (txHash + noteRandomness match)", async () => {
      const sender = await createMockP256Signer()
      const noteRandomness = Fr.random()
      const txHash = Fr.random().toString()

      const changeNote = makeNote({
        amount: 50n,
        l2BlockNumber: 5,
        txHash,
        noteRandomness: noteRandomness.toString(),
      })
      noteSource.addNote(changeNote)

      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      const result = await ledger.markChangeNoteAuthoritativeBySenderChangeEvent({
        decoded,
        meta: { txHash },
      })

      expect(result).toBeDefined()

      const annotation = await ledger.getAnnotation(changeNote.noteHashInner)
      expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
      expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)
    })

    it("selects correct note when multiple notes share same txHash but different noteRandomness", async () => {
      const sender = await createMockP256Signer()
      const txHash = Fr.random().toString()
      const randomness1 = Fr.random()
      const randomness2 = Fr.random()

      const note1 = makeNote({
        amount: 30n,
        l2BlockNumber: 5,
        txHash,
        noteRandomness: randomness1.toString(),
      })
      const note2 = makeNote({
        amount: 70n,
        l2BlockNumber: 5,
        txHash,
        noteRandomness: randomness2.toString(),
      })
      noteSource.addNote(note1)
      noteSource.addNote(note2)

      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness: randomness2,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      const result = await ledger.markChangeNoteAuthoritativeBySenderChangeEvent({
        decoded,
        meta: { txHash },
      })

      expect(result).toBeDefined()

      expect(await ledger.getAnnotation(note1.noteHashInner)).toBeUndefined()
      expect(await ledger.getAnnotation(note2.noteHashInner)).toBeDefined()
    })

    it("rejects sender-change event with invalid signature", async () => {
      const realSender = await createMockP256Signer()
      const wrongSender = await createMockP256Signer()
      const noteRandomness = Fr.random()
      const txHash = Fr.random().toString()

      const changeNote = makeNote({
        amount: 50n,
        l2BlockNumber: 5,
        txHash,
        noteRandomness: noteRandomness.toString(),
      })
      noteSource.addNote(changeNote)

      // Sign with wrong key but attach real sender's pubkey
      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness,
        privateKey: wrongSender.privateKey,
        publicKey: realSender.publicKey,
      })

      await expect(
        ledger.markChangeNoteAuthoritativeBySenderChangeEvent({
          decoded,
          meta: { txHash },
        }),
      ).rejects.toThrow("SenderChangeEvent ECDSA P256 signature verification failed")
    })

    it("returns undefined when no matching note exists yet (pending)", async () => {
      const sender = await createMockP256Signer()
      const noteRandomness = Fr.random()

      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      const result = await ledger.markChangeNoteAuthoritativeBySenderChangeEvent({
        decoded,
        meta: { txHash: Fr.random().toString() },
      })

      expect(result).toBeUndefined()
    })

    it("is idempotent when re-annotating with ChangeDerived provenance", async () => {
      const sender = await createMockP256Signer()
      const noteRandomness = Fr.random()
      const txHash = Fr.random().toString()

      const changeNote = makeNote({
        amount: 50n,
        l2BlockNumber: 5,
        txHash,
        noteRandomness: noteRandomness.toString(),
      })
      noteSource.addNote(changeNote)

      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      await ledger.markChangeNoteAuthoritativeBySenderChangeEvent({ decoded, meta: { txHash } })

      const result2 = await ledger.markChangeNoteAuthoritativeBySenderChangeEvent({
        decoded,
        meta: { txHash },
      })
      expect(result2).toBeDefined()
    })
  })

  // =======================================================================
  // Full reload rehydration
  // =======================================================================

  describe("rehydrateSenderChangeNotes", () => {
    it("annotates change notes from a batch of sender events (simulating full reload)", async () => {
      const sender = await createMockP256Signer()
      const txHash1 = Fr.random().toString()
      const txHash2 = Fr.random().toString()
      const randomness1 = Fr.random()
      const randomness2 = Fr.random()

      const note1 = makeNote({
        amount: 50n,
        l2BlockNumber: 5,
        txHash: txHash1,
        noteRandomness: randomness1.toString(),
      })
      const note2 = makeNote({
        amount: 30n,
        l2BlockNumber: 6,
        txHash: txHash2,
        noteRandomness: randomness2.toString(),
      })
      noteSource.addNote(note1)
      noteSource.addNote(note2)

      const event1 = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness: randomness1,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })
      const event2 = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 70n,
        noteRandomness: randomness2,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      const result = await ledger.rehydrateSenderChangeNotes({
        events: [
          { decoded: event1, meta: { txHash: txHash1, l2BlockNumber: 5 } },
          { decoded: event2, meta: { txHash: txHash2, l2BlockNumber: 6 } },
        ],
      })

      expect(result.annotated).toBe(2)
      expect(result.pending).toBe(0)
      expect(result.failed).toBe(0)

      expect(await ledger.getAnnotation(note1.noteHashInner)).toBeDefined()
      expect(await ledger.getAnnotation(note2.noteHashInner)).toBeDefined()
    })

    it("counts events as pending when notes haven't synced yet", async () => {
      const sender = await createMockP256Signer()
      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness: Fr.random(),
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      const result = await ledger.rehydrateSenderChangeNotes({
        events: [{ decoded, meta: { txHash: Fr.random().toString(), l2BlockNumber: 5 } }],
      })

      expect(result.annotated).toBe(0)
      expect(result.pending).toBe(1)
      expect(result.failed).toBe(0)
    })

    it("counts events as failed when signature is invalid", async () => {
      const sender = await createMockP256Signer()
      const wrongSigner = await createMockP256Signer()
      const noteRandomness = Fr.random()
      const txHash = Fr.random().toString()

      const changeNote = makeNote({
        amount: 50n,
        txHash,
        noteRandomness: noteRandomness.toString(),
      })
      noteSource.addNote(changeNote)

      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness,
        privateKey: wrongSigner.privateKey,
        publicKey: sender.publicKey,
      })

      const result = await ledger.rehydrateSenderChangeNotes({
        events: [{ decoded, meta: { txHash, l2BlockNumber: 5 } }],
      })

      expect(result.annotated).toBe(0)
      expect(result.pending).toBe(0)
      expect(result.failed).toBe(1)
    })
  })

  // =======================================================================
  // Per-tx value-conservation audit
  // =======================================================================

  describe("auditTxConservation", () => {
    it("passes when spent inputs == transfers + change", async () => {
      const sender = await createMockP256Signer()
      const txHash = Fr.random().toString()
      const randomness = Fr.random()
      const inputNullifier = Fr.random().toString()

      const inputNote = makeNote({
        amount: 100n,
        status: NoteLiveness.Nullified,
        siloedNullifier: inputNullifier,
      })
      const changeNote = makeNote({
        amount: 50n,
        txHash,
        noteRandomness: randomness.toString(),
      })
      noteSource.addNote(inputNote)
      noteSource.addNote(changeNote)

      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness: randomness,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      await expect(
        ledger.auditTxConservation({
          txHash,
          senderEvents: [{ decoded }],
          txNullifiers: [inputNullifier],
        }),
      ).resolves.toBeUndefined()
    })

    it("throws when conservation is violated", async () => {
      const sender = await createMockP256Signer()
      const txHash = Fr.random().toString()
      const randomness = Fr.random()
      const inputNullifier = Fr.random().toString()

      const inputNote = makeNote({
        amount: 100n,
        status: NoteLiveness.Nullified,
        siloedNullifier: inputNullifier,
      })
      const inflatedChangeNote = makeNote({
        amount: 999n,
        txHash,
        noteRandomness: randomness.toString(),
      })
      noteSource.addNote(inputNote)
      noteSource.addNote(inflatedChangeNote)

      const decoded = await buildSignedSenderChangeEvent({
        recipientNoteHashInner: Fr.random(),
        transferAmount: 50n,
        noteRandomness: randomness,
        privateKey: sender.privateKey,
        publicKey: sender.publicKey,
      })

      await expect(
        ledger.auditTxConservation({
          txHash,
          senderEvents: [{ decoded }],
          txNullifiers: [inputNullifier],
        }),
      ).rejects.toThrow("Conservation violation")
    })
  })
})
