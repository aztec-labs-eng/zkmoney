// // import "fake-indexeddb/auto"

// // import { Fr } from "@aztec/foundation/curves/bn254"
// // import { createLogger } from "@aztec/foundation/log"
// // import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"

// // import { afterEach, beforeEach, describe, expect, it } from "vitest"

// import { LocalLedgerDb } from "./LocalLedgerDb.js"
// import { FakeDataSource } from "./dataSource.js"
// import {
//   buildReceiptPayload,
//   buildSenderChangePayload,
//   computeSenderKeyHash,
//   createMockP256Signer,
//   pubKeyToHex,
//   ecdsaSigToHex,
//   signReceipt,
//   type DecodedSenderChangeEvent,
// } from "./receiptCrypto.js"
// import {
//   AuthoritativeStatus,
//   NoteLiveness,
//   ProvenanceType,
//   TransferVerificationStatus,
//   VerificationStatus,
//   type NoteFacts,
//   type ReceiptRecord,
//   type TransactionRecord,
// } from "./types.js"

// // // ---------------------------------------------------------------------------
// // // Helpers
// // // ---------------------------------------------------------------------------

// // const logger = createLogger("test:local-ledger")

// /** Mock L1 block number used throughout unit tests. */
// const MOCK_L1_BLOCK = 42n

// const MOCK_L1_BLOCK = 42n

// async function buildSignedReceipt(opts: {
//   noteHashInner: Fr
//   amount: bigint
//   recipientUserId: Fr
//   privateKey: Buffer
//   publicKey: Buffer
//   senderTpkMHash?: Fr
//   l1BlockNumber?: bigint
// }): Promise<ReceiptRecord> {
//   const senderKeyHash = await computeSenderKeyHash(opts.publicKey)
//   const senderTpkMHash = opts.senderTpkMHash ?? Fr.random()
//   const l1BlockNumber = opts.l1BlockNumber ?? MOCK_L1_BLOCK

//   const payload = buildReceiptPayload({
//     noteHashInner: opts.noteHashInner,
//     amount: opts.amount,
//     recipientUserId: opts.recipientUserId,
//     senderTpkMHash,
//     senderKeyHash,
//     l1BlockNumber,
//   })

// //   const sig = await signReceipt(payload, opts.privateKey)

//   return {
//     noteHashInner: opts.noteHashInner.toString(),
//     amount: opts.amount.toString(),
//     recipientUserId: opts.recipientUserId.toString(),
//     senderTpkMHash: senderTpkMHash.toString(),
//     senderKeyHash: senderKeyHash.toString(),
//     senderPubKeyHex: pubKeyToHex(opts.publicKey),
//     ecdsaSigHex: ecdsaSigToHex(sig),
//     l1BlockNumber: l1BlockNumber.toString(),
//     verificationStatus: VerificationStatus.Pending,
//   }
// }

// async function buildSignedSenderChangeEvent(opts: {
//   recipientNoteHashInner: Fr
//   transferAmount: bigint
//   noteRandomness: Fr
//   privateKey: Buffer
//   publicKey: Buffer
//   senderTpkMHash?: Fr
//   l1BlockNumber?: bigint
// }): Promise<DecodedSenderChangeEvent> {
//   const senderKeyHash = await computeSenderKeyHash(opts.publicKey)
//   const senderTpkMHash = opts.senderTpkMHash ?? Fr.random()
//   const l1BlockNumber = opts.l1BlockNumber ?? MOCK_L1_BLOCK

//   const payload = buildSenderChangePayload({
//     recipientNoteHashInner: opts.recipientNoteHashInner,
//     transferAmount: opts.transferAmount,
//     noteRandomness: opts.noteRandomness,
//     senderTpkMHash,
//     senderKeyHash,
//     l1BlockNumber,
//   })

//   const sig = await signReceipt(payload, opts.privateKey)

//   return {
//     recipientNoteHashInner: opts.recipientNoteHashInner,
//     transferAmount: opts.transferAmount,
//     noteRandomness: opts.noteRandomness,
//     senderTpkMHash,
//     l1BlockNumber,
//     senderPubKey: opts.publicKey,
//     ecdsaSig: sig,
//   }
// }

// function makeNote(overrides: Partial<NoteFacts> & { noteIndex: bigint }): NoteFacts {
//   return {
//     noteHashInner: Fr.random().toString(),
//     amount: 100n,
//     l2BlockNumber: 1,
//     status: NoteLiveness.Active,
//     txHash: Fr.random().toString(),
//     noteRandomness: Fr.random().toString(),
//     siloedNullifier: Fr.random().toString(),
//     ...overrides,
//   }
// }

// function makeTxRecord(
//   overrides: Partial<TransactionRecord> & { recipientNoteHashInner: string },
// ): TransactionRecord {
//   return {
//     txHash: Fr.random().toString(),
//     inputNoteHashes: [],
//     inputTotal: "100",
//     transferAmount: "50",
//     expectedChange: "50",
//     status: TransferVerificationStatus.Pending,
//     ...overrides,
//   }
// }

// // // ---------------------------------------------------------------------------
// // // Tests
// // // ---------------------------------------------------------------------------

// // describe("LocalLedgerDb", () => {
// //   let store: AztecIndexedDBStore
// //   let noteSource: FakeDataSource
// //   let db: LocalLedgerDb

// //   beforeEach(async () => {
// //     store = await AztecIndexedDBStore.open(logger, undefined, true)
// //     noteSource = new FakeDataSource()
// //     db = new LocalLedgerDb(store, noteSource)
// //   })

// //   afterEach(async () => {
// //     await store.delete()
// //   })

//   // =======================================================================
//   // Receipt-gated incoming note tests
//   // =======================================================================

//   it("marks a note authoritative after a valid P256-signed receipt", async () => {
//     const sender = await createMockP256Signer()
//     const noteHashInner = Fr.random()
//     const amount = 500n
//     const recipientUserId = Fr.random()

//     const note = makeNote({
//       noteIndex: 1n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//     })
//     noteSource.addNote(note)

//     const before = await db.computeBalances()
//     expect(before.uxSpendable).toBe(500n)
//     expect(before.authoritativeSpendable).toBe(0n)

//     const receipt = await buildSignedReceipt({
//       noteHashInner,
//       amount,
//       recipientUserId,
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)
//     await db.markNoteAuthoritativeByReceipt({ noteIndex: 1n })

// //     const after = await db.computeBalances()
// //     expect(after.uxSpendable).toBe(500n)
// //     expect(after.authoritativeSpendable).toBe(500n)

//     const annotation = await db.getAnnotation(noteHashInner.toString())
//     expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
//     expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)
//   })

//   it("rejects a receipt signed with the wrong key", async () => {
//     const realSender = await createMockP256Signer()
//     const wrongSender = await createMockP256Signer()
//     const noteHashInner = Fr.random()
//     const amount = 200n
//     const recipientUserId = Fr.random()

//     const note = makeNote({
//       noteIndex: 2n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//     })
//     noteSource.addNote(note)

//     const senderKeyHash = await computeSenderKeyHash(realSender.publicKey)
//     const senderTpkMHash = Fr.random()
//     const payload = buildReceiptPayload({
//       noteHashInner,
//       amount,
//       recipientUserId,
//       senderTpkMHash,
//       senderKeyHash,
//       l1BlockNumber: MOCK_L1_BLOCK,
//     })
//     const badSig = await signReceipt(payload, wrongSender.privateKey)

//     const receipt: ReceiptRecord = {
//       noteHashInner: noteHashInner.toString(),
//       amount: amount.toString(),
//       recipientUserId: recipientUserId.toString(),
//       senderTpkMHash: senderTpkMHash.toString(),
//       senderKeyHash: senderKeyHash.toString(),
//       senderPubKeyHex: pubKeyToHex(realSender.publicKey),
//       ecdsaSigHex: ecdsaSigToHex(badSig),
//       l1BlockNumber: MOCK_L1_BLOCK.toString(),
//       verificationStatus: VerificationStatus.Pending,
//     }

//     await db.upsertReceipt(receipt)
//     await expect(db.markNoteAuthoritativeByReceipt({ noteIndex: 2n })).rejects.toThrow(
//       "ECDSA P256 signature verification failed",
//     )

// //     const balances = await db.computeBalances()
// //     expect(balances.authoritativeSpendable).toBe(0n)
// //   })

//   // -----------------------------------------------------------------------
//   // 3. Secondary binding enforcement (note_hash_inner mismatch)
//   // -----------------------------------------------------------------------
//   it("rejects receipt when note_hash_inner does not match", async () => {
//     const sender = await createMockP256Signer()
//     const receiptNoteHash = Fr.random()
//     const actualNoteHash = Fr.random()
//     const amount = 300n

//     const note = makeNote({
//       noteIndex: 3n,
//       noteHashInner: actualNoteHash.toString(),
//       amount,
//     })
//     noteSource.addNote(note)

//     // Receipt binds to a *different* note_hash_inner
//     const receipt = await buildSignedReceipt({
//       noteHashInner: receiptNoteHash,
//       amount,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     await expect(db.markNoteAuthoritativeByReceipt({ noteIndex: 3n })).rejects.toThrow(
//       "Receipt not found",
//     )
//   })

//   it("marks a deposit note as authoritative by caller intent", async () => {
//     const note = makeNote({
//       noteIndex: 4n,
//       amount: 1000n,
//       receiptId: Fr.ZERO.toString(),
//     })
//     noteSource.addNote(note)

// //     await db.markNoteAuthoritativeDeposit({ noteIndex: 4n })

//     const annotation = await db.getAnnotation(note.noteHashInner)
//     expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
//     expect(annotation?.provenanceType).toBe(ProvenanceType.Deposit)

// //     const balances = await db.computeBalances()
// //     expect(balances.uxSpendable).toBe(1000n)
// //     expect(balances.authoritativeSpendable).toBe(1000n)
// //   })

// //   // -----------------------------------------------------------------------
// //   // 5. Change note
// //   // -----------------------------------------------------------------------
// //   it("marks a change note as authoritative", async () => {
// //     const note = makeNote({
// //       noteIndex: 5n,
// //       amount: 50n,
// //       receiptId: Fr.ZERO.toString(),
// //     })
// //     noteSource.addNote(note)

// //     await db.markNoteChangeNote({ noteIndex: 5n })

// //     const annotation = await db.getAnnotation(5n)
// //     expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
// //     expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)

// //     const balances = await db.computeBalances()
// //     expect(balances.authoritativeSpendable).toBe(50n)
// //   })

//   // -----------------------------------------------------------------------
//   // 6. receipt_id dedupe (idempotent upsert)
//   // -----------------------------------------------------------------------
//   it("upserts the same receipt_id idempotently", async () => {
//     const sender = await createMockP256Signer()
//     const noteHashInner = Fr.random()

//     const receipt = await buildSignedReceipt({
//       noteHashInner,
//       amount: 100n,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })

// //     await db.upsertReceipt(receipt)
// //     await db.upsertReceipt(receipt)

//     const stored = await db.getReceipt(noteHashInner.toString())
//     expect(stored).toBeDefined()
//     expect(stored!.noteHashInner).toBe(noteHashInner.toString())
//   })

//   it("excludes nullified notes from both balance figures", async () => {
//     const note1 = makeNote({ noteIndex: 10n, amount: 400n })
//     const note2 = makeNote({ noteIndex: 11n, amount: 600n })
//     noteSource.addNote(note1)
//     noteSource.addNote(note2)

// //     await db.markNoteAuthoritativeDeposit({ noteIndex: 10n })
// //     await db.markNoteAuthoritativeDeposit({ noteIndex: 11n })

// //     const before = await db.computeBalances()
// //     expect(before.uxSpendable).toBe(1000n)
// //     expect(before.authoritativeSpendable).toBe(1000n)

//     noteSource.nullifyNote(10n)

// //     const after = await db.computeBalances()
// //     expect(after.uxSpendable).toBe(600n)
// //     expect(after.authoritativeSpendable).toBe(600n)
// //   })

//   it("counts un-annotated notes in uxSpendable but not authoritativeSpendable", async () => {
//     const annotated = makeNote({ noteIndex: 20n, amount: 300n })
//     const unannotated = makeNote({ noteIndex: 21n, amount: 700n })
//     noteSource.addNote(annotated)
//     noteSource.addNote(unannotated)

// //     await db.markNoteAuthoritativeDeposit({ noteIndex: 20n })

// //     const balances = await db.computeBalances()
// //     expect(balances.uxSpendable).toBe(1000n)
// //     expect(balances.authoritativeSpendable).toBe(300n)
// //   })

//   it("rejects receipt targeting a different recipient", async () => {
//     const sender = await createMockP256Signer()
//     const noteHashInner = Fr.random()
//     const amount = 100n
//     const wrongRecipient = Fr.random()
//     const myUserId = Fr.random()

//     const note = makeNote({
//       noteIndex: 30n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//     })
//     noteSource.addNote(note)

//     const receipt = await buildSignedReceipt({
//       noteHashInner,
//       amount,
//       recipientUserId: wrongRecipient,
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })

// //     const scopedDb = new LocalLedgerDb(store, noteSource, {
// //       recipientUserId: myUserId.toString(),
// //     })
// //     await scopedDb.upsertReceipt(receipt)

//     await expect(scopedDb.markNoteAuthoritativeByReceipt({ noteIndex: 30n })).rejects.toThrow(
//       "recipientUserId mismatch",
//     )
//   })

//   it("rejects receipt when amount does not match note", async () => {
//     const sender = await createMockP256Signer()
//     const noteHashInner = Fr.random()

//     const note = makeNote({
//       noteIndex: 31n,
//       noteHashInner: noteHashInner.toString(),
//       amount: 300n,
//     })
//     noteSource.addNote(note)

//     const receipt = await buildSignedReceipt({
//       noteHashInner,
//       amount: 500n,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     await expect(db.markNoteAuthoritativeByReceipt({ noteIndex: 31n })).rejects.toThrow(
//       "Amount mismatch",
//     )
//   })

//   it("rejects receipt with inconsistent senderKeyHash", async () => {
//     const sender = await createMockP256Signer()
//     const noteHashInner = Fr.random()
//     const amount = 100n
//     const recipientUserId = Fr.random()
//     const fakeSenderKeyHash = Fr.random()
//     const senderTpkMHash = Fr.random()

//     const note = makeNote({
//       noteIndex: 32n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//     })
//     noteSource.addNote(note)

//     const payload = buildReceiptPayload({
//       noteHashInner,
//       amount,
//       recipientUserId,
//       senderTpkMHash,
//       senderKeyHash: fakeSenderKeyHash,
//       l1BlockNumber: MOCK_L1_BLOCK,
//     })
//     const sig = await signReceipt(payload, sender.privateKey)

//     const receipt: ReceiptRecord = {
//       noteHashInner: noteHashInner.toString(),
//       amount: amount.toString(),
//       recipientUserId: recipientUserId.toString(),
//       senderTpkMHash: senderTpkMHash.toString(),
//       senderKeyHash: fakeSenderKeyHash.toString(),
//       senderPubKeyHex: pubKeyToHex(sender.publicKey),
//       ecdsaSigHex: ecdsaSigToHex(sig),
//       l1BlockNumber: MOCK_L1_BLOCK.toString(),
//       verificationStatus: VerificationStatus.Pending,
//     }

// //     await db.upsertReceipt(receipt)

//     await expect(db.markNoteAuthoritativeByReceipt({ noteIndex: 32n })).rejects.toThrow(
//       "pubkey ↔ senderKeyHash consistency check failed",
//     )
//   })

//   // -----------------------------------------------------------------------
//   // 12. receiptId cross-validation (note's embedded receiptId ≠ receipt)
//   // -----------------------------------------------------------------------
//   it("rejects receipt when note's embedded receiptId differs", async () => {
//     const sender = await createMockP256Signer()
//     const noteHashInner = Fr.random()
//     const amount = 100n

//     const note = makeNote({
//       noteIndex: 37n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//     })
//     noteSource.addNote(note)

//     await db.markNoteAuthoritativeDeposit({ noteIndex: 37n })

//     // First: mark as deposit
//     await db.markNoteAuthoritativeDeposit({ noteIndex: 37n })

//     // Now try receipt annotation — should fail because it's already annotated as deposit
//     const receipt = await buildSignedReceipt({
//       noteHashInner,
//       amount,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

//     await expect(db.markNoteAuthoritativeByReceipt({ noteIndex: 37n })).rejects.toThrow(
//       "Note already annotated",
//     )
//   })

//   // -----------------------------------------------------------------------
//   // 13. Replay: same receipt applied to two notes
//   // -----------------------------------------------------------------------
//   it("rejects using the same receipt for a second note", async () => {
//     const sender = await createMockP256Signer()
//     const noteHashInner = Fr.random()
//     const amount = 100n

//     const note = makeNote({
//       noteIndex: 38n,
//       noteHashInner: noteHashInner.toString(),
//       amount,
//     })
//     noteSource.addNote(note)

//     const receipt = await buildSignedReceipt({
//       noteHashInner,
//       amount,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt)

// //     // First note succeeds
// //     await db.markNoteAuthoritativeByReceipt({
// //       noteIndex: 34n,
// //       receiptId: receiptId.toString(),
// //     })

// //     // Second note with the same receiptId must fail
// //     await expect(
// //       db.markNoteAuthoritativeByReceipt({
// //         noteIndex: 35n,
// //         receiptId: receiptId.toString(),
// //       }),
// //     ).rejects.toThrow("Receipt already used")
// //   })

// //   // -----------------------------------------------------------------------
// //   // 14. Receipt not found
// //   // -----------------------------------------------------------------------
// //   it("throws when receipt does not exist", async () => {
// //     const note = makeNote({ noteIndex: 36n })
// //     noteSource.addNote(note)

// //     await expect(
// //       db.markNoteAuthoritativeByReceipt({
// //         noteIndex: 36n,
// //         receiptId: Fr.random().toString(),
// //       }),
// //     ).rejects.toThrow("Receipt not found")
// //   })

// //   // -----------------------------------------------------------------------
// //   // 15. Note not found
// //   // -----------------------------------------------------------------------
// //   it("throws when note does not exist in NoteSource", async () => {
// //     const sender = await createMockP256Signer()
// //     const receiptId = Fr.random()
// //     const receipt = await buildSignedReceipt({
// //       receiptId,
// //       noteHashInner: Fr.random(),
// //       amount: 100n,
// //       recipientUserId: Fr.random(),
// //       privateKey: sender.privateKey,
// //       publicKey: sender.publicKey,
// //     })
// //     await db.upsertReceipt(receipt)

// //     await expect(
// //       db.markNoteAuthoritativeByReceipt({
// //         noteIndex: 999n,
// //         receiptId: receiptId.toString(),
// //       }),
// //     ).rejects.toThrow("Note not found in NoteSource")
// //   })

// //   // -----------------------------------------------------------------------
// //   // 16. Already-annotated note
// //   // -----------------------------------------------------------------------
// //   it("rejects annotating a note that already has an annotation", async () => {
// //     const sender = await createMockP256Signer()
// //     const receiptId1 = Fr.random()
// //     const receiptId2 = Fr.random()
// //     const noteHashInner = Fr.random()
// //     const amount = 100n

// //     const note = makeNote({
// //       noteIndex: 37n,
// //       noteHashInner: noteHashInner.toString(),
// //       amount,
// //       receiptId: receiptId1.toString(),
// //     })
// //     noteSource.addNote(note)

// //     // First receipt succeeds
// //     const receipt1 = await buildSignedReceipt({
// //       receiptId: receiptId1,
// //       noteHashInner,
// //       amount,
// //       recipientUserId: Fr.random(),
// //       privateKey: sender.privateKey,
// //       publicKey: sender.publicKey,
// //     })
// //     await db.upsertReceipt(receipt1)
// //     await db.markNoteAuthoritativeByReceipt({
// //       noteIndex: 37n,
// //       receiptId: receiptId1.toString(),
// //     })

//     // Second receipt on the same note must fail
//     const receipt2 = await buildSignedReceipt({
//       receiptId: receiptId2,
//       noteHashInner,
//       amount: 100n,
//       recipientUserId: Fr.random(),
//       privateKey: sender.privateKey,
//       publicKey: sender.publicKey,
//     })
//     await db.upsertReceipt(receipt2)

// //     await expect(
// //       db.markNoteAuthoritativeByReceipt({
// //         noteIndex: 37n,
// //         receiptId: receiptId2.toString(),
// //       }),
// //     ).rejects.toThrow("Note already annotated")
// //   })
// // })
