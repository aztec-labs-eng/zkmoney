import "fake-indexeddb/auto"

import { Fr } from "@aztec/foundation/curves/bn254"
import { GrumpkinScalar, Point } from "@aztec/foundation/curves/grumpkin"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { LocalLedgerDb } from "./LocalLedgerDb.js"
import { FakeNoteSource } from "./noteSource.js"
import {
  buildReceiptPayload,
  pointToHex,
  schnorrSigToHex,
  signReceipt,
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

const schnorr = new Schnorr()
const logger = createLogger("test:local-ledger")

async function makeKeyPair() {
  const sk = GrumpkinScalar.random()
  const pk = await schnorr.computePublicKey(sk)
  return { sk, pk }
}

async function computeTpkMHash(tpkM: Point): Promise<Fr> {
  return tpkM.hash()
}

/**
 * Build a signed receipt from sender keys + transfer parameters.
 */
async function buildSignedReceipt(opts: {
  receiptId: Fr
  noteHashInner: Fr
  amount: bigint
  recipientUserId: Fr
  senderSk: GrumpkinScalar
  senderPk: Point
}): Promise<ReceiptRecord> {
  const senderTpkMHash = await computeTpkMHash(opts.senderPk)

  const payload = buildReceiptPayload({
    receiptId: opts.receiptId,
    noteHashInner: opts.noteHashInner,
    amount: opts.amount,
    recipientUserId: opts.recipientUserId,
    senderTpkMHash,
  })

  const sig = await signReceipt(payload, opts.senderSk)

  return {
    receiptId: opts.receiptId.toString(),
    noteHashInner: opts.noteHashInner.toString(),
    amount: opts.amount.toString(),
    recipientUserId: opts.recipientUserId.toString(),
    senderTpkMHash: senderTpkMHash.toString(),
    senderTpkMHex: pointToHex(opts.senderPk),
    schnorrSigHex: schnorrSigToHex(sig),
    verificationStatus: VerificationStatus.Pending,
  }
}

function makeNote(overrides: Partial<NoteFacts> & { noteIndex: bigint }): NoteFacts {
  return {
    noteHashInner: Fr.random().toString(),
    amount: 100n,
    receiptId: Fr.random().toString(),
    l2BlockNumber: 1,
    status: NoteLiveness.Active,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("LocalLedgerDb", () => {
  let store: AztecIndexedDBStore
  let noteSource: FakeNoteSource
  let db: LocalLedgerDb

  beforeEach(async () => {
    store = await AztecIndexedDBStore.open(logger, undefined, true)
    noteSource = new FakeNoteSource()
    db = new LocalLedgerDb(store, noteSource)
  })

  afterEach(async () => {
    await store.delete()
  })

  // -----------------------------------------------------------------------
  // 1. Receipt-gated incoming note (happy path)
  // -----------------------------------------------------------------------
  it("marks a note authoritative after a valid Schnorr-signed receipt", async () => {
    const sender = await makeKeyPair()
    const receiptId = Fr.random()
    const noteHashInner = Fr.random()
    const amount = 500n
    const recipientUserId = Fr.random()

    const note = makeNote({
      noteIndex: 1n,
      noteHashInner: noteHashInner.toString(),
      amount,
      receiptId: receiptId.toString(),
    })
    noteSource.addNote(note)

    // Before receipt: only uxSpendable
    const before = await db.computeBalances()
    expect(before.uxSpendable).toBe(500n)
    expect(before.authoritativeSpendable).toBe(0n)

    const receipt = await buildSignedReceipt({
      receiptId,
      noteHashInner,
      amount,
      recipientUserId,
      senderSk: sender.sk,
      senderPk: sender.pk,
    })
    await db.upsertReceipt(receipt)
    await db.markNoteAuthoritativeByReceipt({
      noteIndex: 1n,
      receiptId: receiptId.toString(),
    })

    const after = await db.computeBalances()
    expect(after.uxSpendable).toBe(500n)
    expect(after.authoritativeSpendable).toBe(500n)

    const annotation = await db.getAnnotation(1n)
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)
  })

  // -----------------------------------------------------------------------
  // 2. Schnorr signature verification failure
  // -----------------------------------------------------------------------
  it("rejects a receipt signed with the wrong key", async () => {
    const realSender = await makeKeyPair()
    const wrongSender = await makeKeyPair()
    const receiptId = Fr.random()
    const noteHashInner = Fr.random()
    const amount = 200n
    const recipientUserId = Fr.random()

    const note = makeNote({
      noteIndex: 2n,
      noteHashInner: noteHashInner.toString(),
      amount,
      receiptId: receiptId.toString(),
    })
    noteSource.addNote(note)

    // Sign with wrong key but claim real sender's public key
    const senderTpkMHash = await computeTpkMHash(realSender.pk)
    const payload = buildReceiptPayload({
      receiptId,
      noteHashInner,
      amount,
      recipientUserId,
      senderTpkMHash,
    })
    const badSig = await signReceipt(payload, wrongSender.sk)

    const receipt: ReceiptRecord = {
      receiptId: receiptId.toString(),
      noteHashInner: noteHashInner.toString(),
      amount: amount.toString(),
      recipientUserId: recipientUserId.toString(),
      senderTpkMHash: senderTpkMHash.toString(),
      senderTpkMHex: pointToHex(realSender.pk),
      schnorrSigHex: schnorrSigToHex(badSig),
      verificationStatus: VerificationStatus.Pending,
    }

    await db.upsertReceipt(receipt)
    await expect(
      db.markNoteAuthoritativeByReceipt({
        noteIndex: 2n,
        receiptId: receiptId.toString(),
      }),
    ).rejects.toThrow("Schnorr signature verification failed")

    const balances = await db.computeBalances()
    expect(balances.authoritativeSpendable).toBe(0n)
  })

  // -----------------------------------------------------------------------
  // 3. Secondary binding enforcement (note_hash_inner mismatch)
  // -----------------------------------------------------------------------
  it("rejects receipt when note_hash_inner does not match", async () => {
    const sender = await makeKeyPair()
    const receiptId = Fr.random()
    const receiptNoteHash = Fr.random()
    const actualNoteHash = Fr.random()
    const amount = 300n
    const recipientUserId = Fr.random()

    const note = makeNote({
      noteIndex: 3n,
      noteHashInner: actualNoteHash.toString(),
      amount,
      receiptId: receiptId.toString(),
    })
    noteSource.addNote(note)

    // Receipt binds to a *different* note_hash_inner
    const receipt = await buildSignedReceipt({
      receiptId,
      noteHashInner: receiptNoteHash,
      amount,
      recipientUserId,
      senderSk: sender.sk,
      senderPk: sender.pk,
    })
    await db.upsertReceipt(receipt)

    await expect(
      db.markNoteAuthoritativeByReceipt({
        noteIndex: 3n,
        receiptId: receiptId.toString(),
      }),
    ).rejects.toThrow("note_hash_inner mismatch")
  })

  // -----------------------------------------------------------------------
  // 4. Deposit note (caller intent)
  // -----------------------------------------------------------------------
  it("marks a deposit note as authoritative by caller intent", async () => {
    const note = makeNote({
      noteIndex: 4n,
      amount: 1000n,
      receiptId: Fr.ZERO.toString(),
    })
    noteSource.addNote(note)

    await db.markNoteAuthoritativeDeposit({ noteIndex: 4n })

    const annotation = await db.getAnnotation(4n)
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.Deposit)

    const balances = await db.computeBalances()
    expect(balances.uxSpendable).toBe(1000n)
    expect(balances.authoritativeSpendable).toBe(1000n)
  })

  // -----------------------------------------------------------------------
  // 5. Change note
  // -----------------------------------------------------------------------
  it("marks a change note as authoritative", async () => {
    const note = makeNote({
      noteIndex: 5n,
      amount: 50n,
      receiptId: Fr.ZERO.toString(),
    })
    noteSource.addNote(note)

    await db.markNoteChangeNote({ noteIndex: 5n })

    const annotation = await db.getAnnotation(5n)
    expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
    expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)

    const balances = await db.computeBalances()
    expect(balances.authoritativeSpendable).toBe(50n)
  })

  // -----------------------------------------------------------------------
  // 6. receipt_id dedupe (idempotent upsert)
  // -----------------------------------------------------------------------
  it("upserts the same receipt_id idempotently", async () => {
    const sender = await makeKeyPair()
    const receiptId = Fr.random()
    const noteHashInner = Fr.random()

    const receipt = await buildSignedReceipt({
      receiptId,
      noteHashInner,
      amount: 100n,
      recipientUserId: Fr.random(),
      senderSk: sender.sk,
      senderPk: sender.pk,
    })

    await db.upsertReceipt(receipt)
    await db.upsertReceipt(receipt)

    const stored = await db.getReceipt(receiptId.toString())
    expect(stored).toBeDefined()
    expect(stored!.receiptId).toBe(receiptId.toString())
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
})
