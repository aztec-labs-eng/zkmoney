import "fake-indexeddb/auto"

import { Fr } from "@aztec/foundation/curves/bn254"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { AttestedLedger } from "../attestedLedger.js"
import { FakeDataSource } from "../dataSource.js"
import {
  buildReceiptPayload,
  computeSenderKeyHash,
  createMockP256Signer,
  pubKeyToHex,
  ecdsaSigToHex,
  signReceipt,
  type DecodedRecipientEvent,
} from "../receiptCrypto.js"
import {
  AuthoritativeStatus,
  NoteLiveness,
  ProvenanceType,
  VerificationStatus,
  type NoteFacts,
  type ReceiptRecord,
} from "../types.js"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = createLogger("test:paylink-provenance")

const MOCK_L1_BLOCK = 42n

async function buildSignedReceipt(opts: {
  noteHashInner: Fr
  amount: bigint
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
    senderTpkMHash,
    senderKeyHash,
    l1BlockNumber,
  })

  const sig = await signReceipt(payload, opts.privateKey)

  return {
    noteHashInner: opts.noteHashInner.toString(),
    amount: opts.amount.toString(),
    senderTpkMHash: senderTpkMHash.toString(),
    senderKeyHash: senderKeyHash.toString(),
    senderPubKeyHex: pubKeyToHex(opts.publicKey),
    ecdsaSigHex: ecdsaSigToHex(sig),
    l1BlockNumber: l1BlockNumber.toString(),
    verificationStatus: VerificationStatus.Pending,
  }
}

async function buildSignedReceiptWithAnchor(opts: {
  noteHashInner: Fr
  amount: bigint
  escrowAnchorHash: Fr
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
    escrowAnchorHash: opts.escrowAnchorHash,
    senderTpkMHash,
    senderKeyHash,
    l1BlockNumber,
  })

  const sig = await signReceipt(payload, opts.privateKey)

  return {
    noteHashInner: opts.noteHashInner.toString(),
    amount: opts.amount.toString(),
    senderTpkMHash: senderTpkMHash.toString(),
    senderKeyHash: senderKeyHash.toString(),
    senderPubKeyHex: pubKeyToHex(opts.publicKey),
    ecdsaSigHex: ecdsaSigToHex(sig),
    l1BlockNumber: l1BlockNumber.toString(),
    escrowAnchorHash: opts.escrowAnchorHash.toString(),
    verificationStatus: VerificationStatus.Pending,
  }
}

async function buildDecodedRecipientEvent(opts: {
  noteHashInner: Fr
  amount: bigint
  escrowAnchorHash?: Fr
  privateKey: Buffer
  publicKey: Buffer
  senderTpkMHash?: Fr
  l1BlockNumber?: bigint
}): Promise<DecodedRecipientEvent> {
  const senderKeyHash = await computeSenderKeyHash(opts.publicKey)
  const senderTpkMHash = opts.senderTpkMHash ?? Fr.random()
  const l1BlockNumber = opts.l1BlockNumber ?? MOCK_L1_BLOCK
  const escrowAnchorHash = opts.escrowAnchorHash ?? Fr.ZERO

  const payload = buildReceiptPayload({
    noteHashInner: opts.noteHashInner,
    amount: opts.amount,
    escrowAnchorHash,
    senderTpkMHash,
    senderKeyHash,
    l1BlockNumber,
  })

  const sig = await signReceipt(payload, opts.privateKey)

  return {
    noteHashInner: opts.noteHashInner,
    amount: opts.amount,
    escrowAnchorHash,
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

describe("Paylink provenance", () => {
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
  // buildTransferCapsule
  // =======================================================================

  describe("buildTransferCapsule", () => {
    it("builds a 16-field capsule when p256Signer is configured", async () => {
      const signer = await createMockP256Signer()
      const senderKeyHash = await computeSenderKeyHash(signer.publicKey)
      const tpkMHash = Fr.random()

      const ledgerWithSigner = new AttestedLedger(store, noteSource, {
        p256Signer: signer,
        tpkMHash: tpkMHash.toString(),
        senderKeyHash: senderKeyHash.toString(),
      })

      const noteHashInner = Fr.random()
      const amount = 500n

      const result = await ledgerWithSigner.buildTransferCapsule({
        noteHashInner,
        amount,
        noteRandomness: Fr.random(),
        senderNoteRandomness: Fr.random(),
        l1BlockNumber: MOCK_L1_BLOCK,
      })

      expect(result).toHaveLength(16)
      expect(result[0]!.equals(noteHashInner)).toBe(true)
      expect(result[1]!.equals(new Fr(amount))).toBe(true)
    })

    it("throws when p256Signer is not configured", async () => {
      const tpkMHash = Fr.random()
      const signer = await createMockP256Signer()
      const senderKeyHash = await computeSenderKeyHash(signer.publicKey)

      const ledgerNoSigner = new AttestedLedger(store, noteSource, {
        tpkMHash: tpkMHash.toString(),
        senderKeyHash: senderKeyHash.toString(),
      })

      await expect(
        ledgerNoSigner.buildTransferCapsule({
          noteHashInner: Fr.random(),
          amount: 100n,
          noteRandomness: Fr.random(),
          l1BlockNumber: MOCK_L1_BLOCK,
        }),
      ).rejects.toThrow("p256Signer is required for capsule building")
    })

    it("throws when tpkMHash is not configured", async () => {
      const signer = await createMockP256Signer()
      const senderKeyHash = await computeSenderKeyHash(signer.publicKey)

      const ledgerNoTpk = new AttestedLedger(store, noteSource, {
        p256Signer: signer,
        senderKeyHash: senderKeyHash.toString(),
      })

      await expect(
        ledgerNoTpk.buildTransferCapsule({
          noteHashInner: Fr.random(),
          amount: 100n,
          noteRandomness: Fr.random(),
          l1BlockNumber: MOCK_L1_BLOCK,
        }),
      ).rejects.toThrow("tpkMHash is required for capsule building")
    })

    it("throws when senderKeyHash is not configured", async () => {
      const signer = await createMockP256Signer()
      const tpkMHash = Fr.random()

      const ledgerNoKeyHash = new AttestedLedger(store, noteSource, {
        p256Signer: signer,
        tpkMHash: tpkMHash.toString(),
      })

      await expect(
        ledgerNoKeyHash.buildTransferCapsule({
          noteHashInner: Fr.random(),
          amount: 100n,
          noteRandomness: Fr.random(),
          l1BlockNumber: MOCK_L1_BLOCK,
        }),
      ).rejects.toThrow("senderKeyHash is required for capsule building")
    })

    it("produces all-zero sender crypto fields when senderNoteRandomness is omitted", async () => {
      const signer = await createMockP256Signer()
      const senderKeyHash = await computeSenderKeyHash(signer.publicKey)
      const tpkMHash = Fr.random()

      const ledgerWithSigner = new AttestedLedger(store, noteSource, {
        p256Signer: signer,
        tpkMHash: tpkMHash.toString(),
        senderKeyHash: senderKeyHash.toString(),
      })

      const result = await ledgerWithSigner.buildTransferCapsule({
        noteHashInner: Fr.random(),
        amount: 100n,
        noteRandomness: Fr.random(),
        l1BlockNumber: MOCK_L1_BLOCK,
      })

      expect(result).toHaveLength(16)

      // Fields [11..15] are the sender crypto blob — should be all zeros
      for (let i = 11; i < 16; i++) {
        expect(result[i]!.equals(Fr.ZERO)).toBe(true)
      }
    })
  })

  // =======================================================================
  // markNoteAuthoritativeByPaylinkClaim
  // =======================================================================

  describe("markNoteAuthoritativeByPaylinkClaim", () => {
    it("marks note as PaylinkClaim with valid two-step verification", async () => {
      const depositor = await createMockP256Signer()
      const claimer = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 500n

      // Deposit event signed by depositor
      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      // Claim note
      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      // Claim receipt signed by claimer, with escrowAnchorHash pointing to deposit
      const claimReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: claimNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        privateKey: claimer.privateKey,
        publicKey: claimer.publicKey,
      })
      await ledger.upsertReceipt(claimReceipt)

      await ledger.markNoteAuthoritativeByPaylinkClaim({
        noteHashInner: claimNote.noteHashInner,
        depositRecipientEvent,
      })

      const annotation = await ledger.getAnnotation(claimNoteHash.toString())
      expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
      expect(annotation?.provenanceType).toBe(ProvenanceType.PaylinkClaim)
    })

    it("is idempotent when re-annotating with PaylinkClaim provenance", async () => {
      const depositor = await createMockP256Signer()
      const claimer = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 300n

      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      const claimReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: claimNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        privateKey: claimer.privateKey,
        publicKey: claimer.publicKey,
      })
      await ledger.upsertReceipt(claimReceipt)

      await ledger.markNoteAuthoritativeByPaylinkClaim({
        noteHashInner: claimNote.noteHashInner,
        depositRecipientEvent,
      })

      // Second call should succeed silently
      await expect(
        ledger.markNoteAuthoritativeByPaylinkClaim({
          noteHashInner: claimNote.noteHashInner,
          depositRecipientEvent,
        }),
      ).resolves.toBeUndefined()
    })

    it("rejects when escrowAnchorHash is missing or zero", async () => {
      const depositor = await createMockP256Signer()
      const claimer = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 200n

      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      // Receipt WITHOUT escrowAnchorHash
      const claimReceipt = await buildSignedReceipt({
        noteHashInner: claimNoteHash,
        amount,
        privateKey: claimer.privateKey,
        publicKey: claimer.publicKey,
      })
      await ledger.upsertReceipt(claimReceipt)

      await expect(
        ledger.markNoteAuthoritativeByPaylinkClaim({
          noteHashInner: claimNote.noteHashInner,
          depositRecipientEvent,
        }),
      ).rejects.toThrow("escrowAnchorHash missing or zero")
    })

    it("rejects when deposit noteHashInner doesn't match escrowAnchorHash", async () => {
      const depositor = await createMockP256Signer()
      const claimer = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const wrongDepositHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 200n

      // Deposit event with noteHashInner = depositNoteHash
      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      // Claim receipt with escrowAnchorHash = wrongDepositHash (different from deposit event)
      const claimReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: claimNoteHash,
        amount,
        escrowAnchorHash: wrongDepositHash,
        privateKey: claimer.privateKey,
        publicKey: claimer.publicKey,
      })
      await ledger.upsertReceipt(claimReceipt)

      await expect(
        ledger.markNoteAuthoritativeByPaylinkClaim({
          noteHashInner: claimNote.noteHashInner,
          depositRecipientEvent,
        }),
      ).rejects.toThrow("Deposit noteHashInner mismatch")
    })

    it("rejects when deposit receipt signature is invalid", async () => {
      const depositor = await createMockP256Signer()
      const wrongSigner = await createMockP256Signer()
      const claimer = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 200n

      // Deposit event signed with wrong key but using depositor's public key
      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: wrongSigner.privateKey,
        publicKey: depositor.publicKey,
      })

      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      const claimReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: claimNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        privateKey: claimer.privateKey,
        publicKey: claimer.publicKey,
      })
      await ledger.upsertReceipt(claimReceipt)

      await expect(
        ledger.markNoteAuthoritativeByPaylinkClaim({
          noteHashInner: claimNote.noteHashInner,
          depositRecipientEvent,
        }),
      ).rejects.toThrow("Deposit RecipientEvent ECDSA P256 signature verification failed")
    })

    it("rejects when claimer receipt signature is invalid", async () => {
      const depositor = await createMockP256Signer()
      const claimer = await createMockP256Signer()
      const wrongSigner = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 200n

      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      // Build receipt payload with claimer's pubkey but sign with wrong key
      const senderKeyHash = await computeSenderKeyHash(claimer.publicKey)
      const senderTpkMHash = Fr.random()
      const payload = buildReceiptPayload({
        noteHashInner: claimNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        senderTpkMHash,
        senderKeyHash,
        l1BlockNumber: MOCK_L1_BLOCK,
      })
      const badSig = await signReceipt(payload, wrongSigner.privateKey)

      const claimReceipt: ReceiptRecord = {
        noteHashInner: claimNoteHash.toString(),
        amount: amount.toString(),
        senderTpkMHash: senderTpkMHash.toString(),
        senderKeyHash: senderKeyHash.toString(),
        senderPubKeyHex: pubKeyToHex(claimer.publicKey),
        ecdsaSigHex: ecdsaSigToHex(badSig),
        l1BlockNumber: MOCK_L1_BLOCK.toString(),
        escrowAnchorHash: depositNoteHash.toString(),
        verificationStatus: VerificationStatus.Pending,
      }
      await ledger.upsertReceipt(claimReceipt)

      await expect(
        ledger.markNoteAuthoritativeByPaylinkClaim({
          noteHashInner: claimNote.noteHashInner,
          depositRecipientEvent,
        }),
      ).rejects.toThrow("ECDSA P256 signature verification failed")
    })

    it("rejects when note already has different annotation", async () => {
      const depositor = await createMockP256Signer()
      const claimer = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 300n

      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      // First, annotate as Deposit
      await ledger.markNoteAuthoritativeDeposit({ noteHashInner: claimNote.noteHashInner })

      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const claimReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: claimNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        privateKey: claimer.privateKey,
        publicKey: claimer.publicKey,
      })
      await ledger.upsertReceipt(claimReceipt)

      await expect(
        ledger.markNoteAuthoritativeByPaylinkClaim({
          noteHashInner: claimNote.noteHashInner,
          depositRecipientEvent,
        }),
      ).rejects.toThrow("Note already annotated")
    })

    it("counts PaylinkClaim notes in authoritativeSpendable", async () => {
      const depositor = await createMockP256Signer()
      const claimer = await createMockP256Signer()

      const depositNoteHash = Fr.random()
      const claimNoteHash = Fr.random()
      const amount = 750n

      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const claimNote = makeNote({
        noteHashInner: claimNoteHash.toString(),
        amount,
      })
      noteSource.addNote(claimNote)

      const before = await ledger.computeBalances()
      expect(before.uxSpendable).toBe(750n)
      expect(before.authoritativeSpendable).toBe(0n)

      const claimReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: claimNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        privateKey: claimer.privateKey,
        publicKey: claimer.publicKey,
      })
      await ledger.upsertReceipt(claimReceipt)

      await ledger.markNoteAuthoritativeByPaylinkClaim({
        noteHashInner: claimNote.noteHashInner,
        depositRecipientEvent,
      })

      const after = await ledger.computeBalances()
      expect(after.uxSpendable).toBe(750n)
      expect(after.authoritativeSpendable).toBe(750n)
    })
  })

  // =======================================================================
  // markNoteAuthoritativeByPaylinkRefund
  // =======================================================================

  describe("markNoteAuthoritativeByPaylinkRefund", () => {
    it("marks note as PaylinkRefund with valid verification", async () => {
      const depositor = await createMockP256Signer()
      const refunder = await createMockP256Signer()
      const depositorKeyHash = await computeSenderKeyHash(depositor.publicKey)

      const depositNoteHash = Fr.random()
      const refundNoteHash = Fr.random()
      const amount = 400n

      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const refundNote = makeNote({
        noteHashInner: refundNoteHash.toString(),
        amount,
      })
      noteSource.addNote(refundNote)

      const refundReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: refundNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        privateKey: refunder.privateKey,
        publicKey: refunder.publicKey,
      })

      // Create ledger with senderKeyHash matching the depositor
      const ledgerWithKey = new AttestedLedger(store, noteSource, {
        senderKeyHash: depositorKeyHash.toString(),
      })
      await ledgerWithKey.upsertReceipt(refundReceipt)

      await ledgerWithKey.markNoteAuthoritativeByPaylinkRefund({
        noteHashInner: refundNote.noteHashInner,
        depositRecipientEvent,
      })

      const annotation = await ledgerWithKey.getAnnotation(refundNoteHash.toString())
      expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
      expect(annotation?.provenanceType).toBe(ProvenanceType.PaylinkRefund)
    })

    it("rejects when refunder is not the original depositor", async () => {
      const depositor = await createMockP256Signer()
      const refunder = await createMockP256Signer()
      const unrelatedSigner = await createMockP256Signer()
      const unrelatedKeyHash = await computeSenderKeyHash(unrelatedSigner.publicKey)

      const depositNoteHash = Fr.random()
      const refundNoteHash = Fr.random()
      const amount = 400n

      const depositRecipientEvent = await buildDecodedRecipientEvent({
        noteHashInner: depositNoteHash,
        amount,
        privateKey: depositor.privateKey,
        publicKey: depositor.publicKey,
      })

      const refundNote = makeNote({
        noteHashInner: refundNoteHash.toString(),
        amount,
      })
      noteSource.addNote(refundNote)

      const refundReceipt = await buildSignedReceiptWithAnchor({
        noteHashInner: refundNoteHash,
        amount,
        escrowAnchorHash: depositNoteHash,
        privateKey: refunder.privateKey,
        publicKey: refunder.publicKey,
      })

      // Create ledger with senderKeyHash that does NOT match the depositor
      const ledgerWrongKey = new AttestedLedger(store, noteSource, {
        senderKeyHash: unrelatedKeyHash.toString(),
      })
      await ledgerWrongKey.upsertReceipt(refundReceipt)

      await expect(
        ledgerWrongKey.markNoteAuthoritativeByPaylinkRefund({
          noteHashInner: refundNote.noteHashInner,
          depositRecipientEvent,
        }),
      ).rejects.toThrow("Refunder is not the original depositor")
    })
  })

  // =======================================================================
  // Rollback
  // =======================================================================

  it("rollbackToBlock deletes paylink annotations above the cutoff", async () => {
    const depositor = await createMockP256Signer()
    const claimer = await createMockP256Signer()

    const depositNoteHash = Fr.random()
    const claimNoteHash = Fr.random()
    const amount = 200n

    const depositRecipientEvent = await buildDecodedRecipientEvent({
      noteHashInner: depositNoteHash,
      amount,
      privateKey: depositor.privateKey,
      publicKey: depositor.publicKey,
    })

    const claimNote = makeNote({
      noteHashInner: claimNoteHash.toString(),
      amount,
      l2BlockNumber: 10,
    })
    noteSource.addNote(claimNote)

    const claimReceipt = await buildSignedReceiptWithAnchor({
      noteHashInner: claimNoteHash,
      amount,
      escrowAnchorHash: depositNoteHash,
      privateKey: claimer.privateKey,
      publicKey: claimer.publicKey,
    })
    await ledger.upsertReceipt(claimReceipt)

    await ledger.markNoteAuthoritativeByPaylinkClaim({
      noteHashInner: claimNote.noteHashInner,
      depositRecipientEvent,
    })

    expect(await ledger.getAnnotation(claimNoteHash.toString())).toBeDefined()

    await ledger.rollbackToBlock(5)

    expect(await ledger.getAnnotation(claimNoteHash.toString())).toBeUndefined()
  })
})
