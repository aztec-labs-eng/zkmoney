// import "fake-indexeddb/auto"

// import { Fr } from "@aztec/foundation/curves/bn254"
// import { createLogger } from "@aztec/foundation/log"
// import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"

// import { afterEach, beforeEach, describe, expect, it } from "vitest"

// import { LocalLedgerDb } from "./LocalLedgerDb.js"
// import { FakeDataSource } from "./dataSource.js"
// import {
//   buildReceiptPayload,
//   computeSenderKeyHash,
//   createMockP256Signer,
//   pubKeyToHex,
//   ecdsaSigToHex,
//   signReceipt,
// } from "./receiptCrypto.js"
// import {
//   AuthoritativeStatus,
//   NoteLiveness,
//   ProvenanceType,
//   VerificationStatus,
//   type NoteFacts,
//   type ReceiptRecord,
// } from "./types.js"

// // ---------------------------------------------------------------------------
// // Helpers
// // ---------------------------------------------------------------------------

// const logger = createLogger("test:local-ledger")

// /**
//  * Build a signed receipt from a P256 signer + transfer parameters.
//  */
// async function buildSignedReceipt(opts: {
//   receiptId: Fr
//   noteHashInner: Fr
//   amount: bigint
//   recipientUserId: Fr
//   privateKey: Buffer
//   publicKey: Buffer
//   senderTpkMHash?: Fr
// }): Promise<ReceiptRecord> {
//   const senderKeyHash = await computeSenderKeyHash(opts.publicKey)
//   const senderTpkMHash = opts.senderTpkMHash ?? Fr.random()

//   const payload = buildReceiptPayload({
//     receiptId: opts.receiptId,
//     noteHashInner: opts.noteHashInner,
//     amount: opts.amount,
//     recipientUserId: opts.recipientUserId,
//     senderTpkMHash,
//     senderKeyHash,
//   })

//   const sig = await signReceipt(payload, opts.privateKey)

//   return {
//     receiptId: opts.receiptId.toString(),
//     noteHashInner: opts.noteHashInner.toString(),
//     amount: opts.amount.toString(),
//     recipientUserId: opts.recipientUserId.toString(),
//     senderTpkMHash: senderTpkMHash.toString(),
//     senderKeyHash: senderKeyHash.toString(),
//     senderPubKeyHex: pubKeyToHex(opts.publicKey),
//     ecdsaSigHex: ecdsaSigToHex(sig),
//     verificationStatus: VerificationStatus.Pending,
//   }
// }

// function makeNote(overrides: Partial<NoteFacts> & { noteIndex: bigint }): NoteFacts {
//   return {
//     noteHashInner: Fr.random().toString(),
//     amount: 100n,
//     receiptId: Fr.random().toString(),
//     l2BlockNumber: 1,
//     status: NoteLiveness.Active,
//     ...overrides,
//   }
// }

// // ---------------------------------------------------------------------------
// // Tests
// // ---------------------------------------------------------------------------

// describe("LocalLedgerDb", () => {
//   let store: AztecIndexedDBStore
//   let noteSource: FakeDataSource
//   let db: LocalLedgerDb

//   beforeEach(async () => {
//     store = await AztecIndexedDBStore.open(logger, undefined, true)
//     noteSource = new FakeDataSource()
//     db = new LocalLedgerDb(store, noteSource)
//   })

//   afterEach(async () => {
//     await store.delete()
//   })

//   // -----------------------------------------------------------------------
//   // 1. Receipt-gated incoming note (happy path)
//   // -----------------------------------------------------------------------
//   it("marks a note authoritative after a valid P256-signed receipt", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const noteHashInner = Fr.random()
//     const amount = 500n
//     const recipientUserId = Fr.random()

//     const note = makeNote({
//       noteIndex: 1n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: receiptId.toString(),
//     })
//     noteSource.addNote(note)

//     // Before receipt: only uxSpendable
//     const before = await db.computeBalances()
//     expect(before.uxSpendable).toBe(500n)
//     expect(before.authoritativeSpendable).toBe(0n)

//     const receipt = await buildSignedReceipt({
//       receiptId,
//       noteHashInner,
//       amount,
//       recipientUserId,
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)
//     await db.markNoteAuthoritativeByReceipt({
//       noteIndex: 1n,
//       receiptId: receiptId.toString(),
//     })

//     const after = await db.computeBalances()
//     expect(after.uxSpendable).toBe(500n)
//     expect(after.authoritativeSpendable).toBe(500n)

//     const annotation = await db.getAnnotation(1n)
//     expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
//     expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)
//   })

//   // -----------------------------------------------------------------------
//   // 2. ECDSA P256 signature verification failure
//   // -----------------------------------------------------------------------
//   it("rejects a receipt signed with the wrong key", async () => {
//     const realSender = await createMockP256Signer()
//     const wrongSender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const noteHashInner = Fr.random()
//     const amount = 200n
//     const recipientUserId = Fr.random()

//     const note = makeNote({
//       noteIndex: 2n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: receiptId.toString(),
//     })
//     noteSource.addNote(note)

//     // Sign with wrong key but claim real sender's public key
//     const senderKeyHash = await computeSenderKeyHash(realSender.publicKey)
//     const senderTpkMHash = Fr.random()
//     const payload = buildReceiptPayload({
//       receiptId,
//       noteHashInner,
//       amount,
//       recipientUserId,
//       senderTpkMHash,
//       senderKeyHash,
//     })
//     const badSig = await signReceipt(payload, wrongSender.privateKey)

//     const receipt: ReceiptRecord = {
//       receiptId: receiptId.toString(),
//       noteHashInner: noteHashInner.toString(),
//       amount: amount.toString(),
//       recipientUserId: recipientUserId.toString(),
//       senderTpkMHash: senderTpkMHash.toString(),
//       senderKeyHash: senderKeyHash.toString(),
//       senderPubKeyHex: pubKeyToHex(realSender.publicKey),
//       ecdsaSigHex: ecdsaSigToHex(badSig),
//       verificationStatus: VerificationStatus.Pending,
//     }

//     await db.upsertReceipt(receipt)
//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 2n,
//         receiptId: receiptId.toString(),
//       }),
//     ).rejects.toThrow("ECDSA P256 signature verification failed")

//     const balances = await db.computeBalances()
//     expect(balances.authoritativeSpendable).toBe(0n)
//   })

//   // -----------------------------------------------------------------------
//   // 3. Secondary binding enforcement (note_hash_inner mismatch)
//   // -----------------------------------------------------------------------
//   it("rejects receipt when note_hash_inner does not match", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const receiptNoteHash = Fr.random()
//     const actualNoteHash = Fr.random()
//     const amount = 300n
//     const recipientUserId = Fr.random()

//     const note = makeNote({
//       noteIndex: 3n,
//       noteHashInner: actualNoteHash.toString(),
//       amount,
//       receiptId: receiptId.toString(),
//     })
//     noteSource.addNote(note)

//     // Receipt binds to a *different* note_hash_inner
//     const receipt = await buildSignedReceipt({
//       receiptId,
//       noteHashInner: receiptNoteHash,
//       amount,
//       recipientUserId,
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 3n,
//         receiptId: receiptId.toString(),
//       }),
//     ).rejects.toThrow("note_hash_inner mismatch")
//   })

//   // -----------------------------------------------------------------------
//   // 4. Deposit note (caller intent)
//   // -----------------------------------------------------------------------
//   it("marks a deposit note as authoritative by caller intent", async () => {
//     const note = makeNote({
//       noteIndex: 4n,
//       amount: 1000n,
//       receiptId: Fr.ZERO.toString(),
//     })
//     noteSource.addNote(note)

//     await db.markNoteAuthoritativeDeposit({ noteIndex: 4n })

//     const annotation = await db.getAnnotation(4n)
//     expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
//     expect(annotation?.provenanceType).toBe(ProvenanceType.Deposit)

//     const balances = await db.computeBalances()
//     expect(balances.uxSpendable).toBe(1000n)
//     expect(balances.authoritativeSpendable).toBe(1000n)
//   })

//   // -----------------------------------------------------------------------
//   // 5. Change note
//   // -----------------------------------------------------------------------
//   it("marks a change note as authoritative", async () => {
//     const note = makeNote({
//       noteIndex: 5n,
//       amount: 50n,
//       receiptId: Fr.ZERO.toString(),
//     })
//     noteSource.addNote(note)

//     await db.markNoteChangeNote({ noteIndex: 5n })

//     const annotation = await db.getAnnotation(5n)
//     expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
//     expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)

//     const balances = await db.computeBalances()
//     expect(balances.authoritativeSpendable).toBe(50n)
//   })

//   // -----------------------------------------------------------------------
//   // 6. receipt_id dedupe (idempotent upsert)
//   // -----------------------------------------------------------------------
//   it("upserts the same receipt_id idempotently", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const noteHashInner = Fr.random()

//     const receipt = await buildSignedReceipt({
//       receiptId,
//       noteHashInner,
//       amount: 100n,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })

//     await db.upsertReceipt(receipt)
//     await db.upsertReceipt(receipt)

//     const stored = await db.getReceipt(receiptId.toString())
//     expect(stored).toBeDefined()
//     expect(stored!.receiptId).toBe(receiptId.toString())
//   })

//   // -----------------------------------------------------------------------
//   // 7. Balance recomputation after nullification
//   // -----------------------------------------------------------------------
//   it("excludes nullified notes from both balance figures", async () => {
//     const note1 = makeNote({ noteIndex: 10n, amount: 400n })
//     const note2 = makeNote({ noteIndex: 11n, amount: 600n })
//     noteSource.addNote(note1)
//     noteSource.addNote(note2)

//     await db.markNoteAuthoritativeDeposit({ noteIndex: 10n })
//     await db.markNoteAuthoritativeDeposit({ noteIndex: 11n })

//     const before = await db.computeBalances()
//     expect(before.uxSpendable).toBe(1000n)
//     expect(before.authoritativeSpendable).toBe(1000n)

//     // Nullify note 10
//     noteSource.nullifyNote(10n)

//     const after = await db.computeBalances()
//     expect(after.uxSpendable).toBe(600n)
//     expect(after.authoritativeSpendable).toBe(600n)
//   })

//   // -----------------------------------------------------------------------
//   // 8. Un-annotated notes
//   // -----------------------------------------------------------------------
//   it("counts un-annotated notes in uxSpendable but not authoritativeSpendable", async () => {
//     const annotated = makeNote({ noteIndex: 20n, amount: 300n })
//     const unannotated = makeNote({ noteIndex: 21n, amount: 700n })
//     noteSource.addNote(annotated)
//     noteSource.addNote(unannotated)

//     await db.markNoteAuthoritativeDeposit({ noteIndex: 20n })

//     const balances = await db.computeBalances()
//     expect(balances.uxSpendable).toBe(1000n)
//     expect(balances.authoritativeSpendable).toBe(300n)
//   })

//   // -----------------------------------------------------------------------
//   // 9. recipientUserId mismatch
//   // -----------------------------------------------------------------------
//   it("rejects receipt targeting a different recipient", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const noteHashInner = Fr.random()
//     const amount = 100n
//     const wrongRecipient = Fr.random()
//     const myUserId = Fr.random()

//     const note = makeNote({
//       noteIndex: 30n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: receiptId.toString(),
//     })
//     noteSource.addNote(note)

//     const receipt = await buildSignedReceipt({
//       receiptId,
//       noteHashInner,
//       amount,
//       recipientUserId: wrongRecipient,
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })

//     const scopedDb = new LocalLedgerDb(store, noteSource, {
//       recipientUserId: myUserId.toString(),
//     })
//     await scopedDb.upsertReceipt(receipt)

//     await expect(
//       scopedDb.markNoteAuthoritativeByReceipt({
//         noteIndex: 30n,
//         receiptId: receiptId.toString(),
//       }),
//     ).rejects.toThrow("recipientUserId mismatch")
//   })

//   // -----------------------------------------------------------------------
//   // 10. Amount mismatch
//   // -----------------------------------------------------------------------
//   it("rejects receipt when amount does not match note", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const noteHashInner = Fr.random()

//     const note = makeNote({
//       noteIndex: 31n,
//       noteHashInner: noteHashInner.toString(),
//       amount: 300n,
//       receiptId: receiptId.toString(),
//     })
//     noteSource.addNote(note)

//     const receipt = await buildSignedReceipt({
//       receiptId,
//       noteHashInner,
//       amount: 500n,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 31n,
//         receiptId: receiptId.toString(),
//       }),
//     ).rejects.toThrow("Amount mismatch")
//   })

//   // -----------------------------------------------------------------------
//   // 11. senderKeyHash inconsistency (pubkey doesn't match claimed hash)
//   // -----------------------------------------------------------------------
//   it("rejects receipt with inconsistent senderKeyHash", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const noteHashInner = Fr.random()
//     const amount = 100n
//     const recipientUserId = Fr.random()
//     const fakeSenderKeyHash = Fr.random()
//     const senderTpkMHash = Fr.random()

//     const note = makeNote({
//       noteIndex: 32n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: receiptId.toString(),
//     })
//     noteSource.addNote(note)

//     // Sign a payload with the fake senderKeyHash so the ECDSA sig is valid
//     const payload = buildReceiptPayload({
//       receiptId,
//       noteHashInner,
//       amount,
//       recipientUserId,
//       senderTpkMHash,
//       senderKeyHash: fakeSenderKeyHash,
//     })
//     const sig = await signReceipt(payload, sender.privateKey)

//     const receipt: ReceiptRecord = {
//       receiptId: receiptId.toString(),
//       noteHashInner: noteHashInner.toString(),
//       amount: amount.toString(),
//       recipientUserId: recipientUserId.toString(),
//       senderTpkMHash: senderTpkMHash.toString(),
//       senderKeyHash: fakeSenderKeyHash.toString(),
//       senderPubKeyHex: pubKeyToHex(sender.publicKey),
//       ecdsaSigHex: ecdsaSigToHex(sig),
//       verificationStatus: VerificationStatus.Pending,
//     }

//     await db.upsertReceipt(receipt)

//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 32n,
//         receiptId: receiptId.toString(),
//       }),
//     ).rejects.toThrow("pubkey ↔ senderKeyHash consistency check failed")
//   })

//   // -----------------------------------------------------------------------
//   // 12. receiptId cross-validation (note's embedded receiptId ≠ receipt)
//   // -----------------------------------------------------------------------
//   it("rejects receipt when note's embedded receiptId differs", async () => {
//     const sender = await createMockP256Signer()
//     const noteReceiptId = Fr.random()
//     const differentReceiptId = Fr.random()
//     const noteHashInner = Fr.random()
//     const amount = 100n

//     const note = makeNote({
//       noteIndex: 33n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: noteReceiptId.toString(),
//     })
//     noteSource.addNote(note)

//     const receipt = await buildSignedReceipt({
//       receiptId: differentReceiptId,
//       noteHashInner,
//       amount,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 33n,
//         receiptId: differentReceiptId.toString(),
//       }),
//     ).rejects.toThrow("receiptId mismatch")
//   })

//   // -----------------------------------------------------------------------
//   // 13. Replay: same receipt applied to two notes
//   // -----------------------------------------------------------------------
//   it("rejects using the same receipt for a second note", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const noteHashInner = Fr.random()
//     const amount = 100n

//     // Both notes share the same noteHashInner/amount/receiptId (edge case:
//     // duplicate notes). The replay guard is the last line of defense here.
//     const note1 = makeNote({
//       noteIndex: 34n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: receiptId.toString(),
//     })
//     const note2 = makeNote({
//       noteIndex: 35n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: receiptId.toString(),
//     })
//     noteSource.addNote(note1)
//     noteSource.addNote(note2)

//     const receipt = await buildSignedReceipt({
//       receiptId,
//       noteHashInner,
//       amount,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     // First note succeeds
//     await db.markNoteAuthoritativeByReceipt({
//       noteIndex: 34n,
//       receiptId: receiptId.toString(),
//     })

//     // Second note with the same receiptId must fail
//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 35n,
//         receiptId: receiptId.toString(),
//       }),
//     ).rejects.toThrow("Receipt already used")
//   })

//   // -----------------------------------------------------------------------
//   // 14. Receipt not found
//   // -----------------------------------------------------------------------
//   it("throws when receipt does not exist", async () => {
//     const note = makeNote({ noteIndex: 36n })
//     noteSource.addNote(note)

//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 36n,
//         receiptId: Fr.random().toString(),
//       }),
//     ).rejects.toThrow("Receipt not found")
//   })

//   // -----------------------------------------------------------------------
//   // 15. Note not found
//   // -----------------------------------------------------------------------
//   it("throws when note does not exist in NoteSource", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId = Fr.random()
//     const receipt = await buildSignedReceipt({
//       receiptId,
//       noteHashInner: Fr.random(),
//       amount: 100n,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 999n,
//         receiptId: receiptId.toString(),
//       }),
//     ).rejects.toThrow("Note not found in NoteSource")
//   })

//   // -----------------------------------------------------------------------
//   // 16. Already-annotated note
//   // -----------------------------------------------------------------------
//   it("rejects annotating a note that already has an annotation", async () => {
//     const sender = await createMockP256Signer()
//     const receiptId1 = Fr.random()
//     const receiptId2 = Fr.random()
//     const noteHashInner = Fr.random()
//     const amount = 100n

//     const note = makeNote({
//       noteIndex: 37n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//       receiptId: receiptId1.toString(),
//     })
//     noteSource.addNote(note)

//     // First receipt succeeds
//     const receipt1 = await buildSignedReceipt({
//       receiptId: receiptId1,
//       noteHashInner,
//       amount,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt1)
//     await db.markNoteAuthoritativeByReceipt({
//       noteIndex: 37n,
//       receiptId: receiptId1.toString(),
//     })

//     // Second receipt on the same note must fail
//     const receipt2 = await buildSignedReceipt({
//       receiptId: receiptId2,
//       noteHashInner,
//       amount,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt2)

//     await expect(
//       db.markNoteAuthoritativeByReceipt({
//         noteIndex: 37n,
//         receiptId: receiptId2.toString(),
//       }),
//     ).rejects.toThrow("Note already annotated")
//   })
// })
