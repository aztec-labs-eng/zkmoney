// // import { Fr } from "@aztec/foundation/curves/bn254"
// // import type { AztecAsyncKVStore, AztecAsyncMap } from "@aztec/kv-store/interfaces"
// // import type { AztecAddress } from "@aztec/stdlib/aztec-address"

// import type { NoteLogSource } from "./dataSource.js"
// import {
//   buildReceiptPayload,
//   buildSenderChangePayload,
//   pubKeyFromHex,
//   ecdsaSigFromHex,
//   verifyReceiptSignature,
//   verifySenderKeyHashConsistency,
//   computeSenderKeyHash,
//   isSentinelSenderChangeEvent,
//   type DecodedSenderChangeEvent,
// } from "./receiptCrypto.js"
// import {
//   AuthoritativeStatus,
//   type BalanceResult,
//   type DepositRecord,
//   DepositRecordSchema,
//   type L1DepositEvent,
//   type NoteAnnotation,
//   NoteAnnotationSchema,
//   NoteLiveness,
//   type NoteFacts,
//   ProvenanceType,
//   type ReceiptRecord,
//   ReceiptRecordSchema,
//   type RehydrateDepositResult,
//   type RehydrateResult,
// } from "./types.js"

// // // ---------------------------------------------------------------------------
// // // Helpers
// // // ---------------------------------------------------------------------------

// function annotationKey(noteHashInner: string): string {
//   return noteHashInner
// }

// function receiptKey(noteHashInner: string): string {
//   return noteHashInner
// }

// function depositKey(messageKey: string, messageLeafIndex: bigint | string): string {
//   return `${messageKey}:${messageLeafIndex}`
// }

// // // ---------------------------------------------------------------------------
// // // LocalLedgerDb
// // // ---------------------------------------------------------------------------

// export interface LocalLedgerDbOpts {
//   scope?: AztecAddress
//   token?: AztecAddress
//   recipientUserId?: string
//   /** Expected sender key hash (Fr hex) for verifying SenderChangeEvent signatures. */
//   senderKeyHash?: string
// }

// export class LocalLedgerDb {
//   private readonly annotations: AztecAsyncMap<string, NoteAnnotation>
//   private readonly receipts: AztecAsyncMap<string, ReceiptRecord>
//   private readonly deposits: AztecAsyncMap<string, DepositRecord>

//   constructor(
//     private readonly store: AztecAsyncKVStore,
//     private readonly noteSource: NoteLogSource,
//     private readonly opts: LocalLedgerDbOpts = {},
//   ) {
//     const prefix =
//       opts.scope && opts.token ? `${opts.scope.toString()}:${opts.token.toString()}` : "default"

//     this.annotations = store.openMap<string, NoteAnnotation>(`ll:note_annotations:${prefix}`)
//     this.receipts = store.openMap<string, ReceiptRecord>(`ll:receipts:${prefix}`)
//     this.deposits = store.openMap<string, DepositRecord>(`ll:deposits:${prefix}`)
//   }

// //   // -----------------------------------------------------------------------
// //   // Internal helpers
// //   // -----------------------------------------------------------------------

// //   private async fetchNotes() {
// //     return this.noteSource.getNotes({
// //       token: this.opts.token!,
// //       scope: this.opts.scope!,
// //     })
// //   }

//   private async findNoteOrThrow(noteIndex: bigint) {
//     const allNotes = await this.fetchNotes()
//     const note = allNotes.find((n) => n.noteIndex === noteIndex)
//     if (!note) {
//       throw new Error(`Note not found in NoteSource: index=${noteIndex}`)
//     }
//     return note
//   }

// //   // -----------------------------------------------------------------------
// //   // Receipts
// //   // -----------------------------------------------------------------------

//   /** Store a receipt record. Idempotent for the same `noteHashInner`. */
//   async upsertReceipt(receipt: ReceiptRecord): Promise<void> {
//     ReceiptRecordSchema.parse(receipt)
//     await this.receipts.set(receiptKey(receipt.noteHashInner), receipt)
//   }

//   async getReceipt(noteHashInner: string): Promise<ReceiptRecord | undefined> {
//     const raw = await this.receipts.getAsync(receiptKey(noteHashInner))
//     if (!raw) return undefined
//     return ReceiptRecordSchema.parse(raw)
//   }

//   // -----------------------------------------------------------------------
//   // Transaction records (sender-side outgoing transfer tracking)
//   // -----------------------------------------------------------------------

//   /**
//    * Persist an outgoing transfer record. Called at send time (before mining)
//    * so the record survives app restarts. Idempotent for the same `recipientNoteHashInner`.
//    */
//   async recordOutgoingTransfer(record: TransactionRecord): Promise<void> {
//     TransactionRecordSchema.parse(record)
//     if (record.status !== TransferVerificationStatus.Pending) {
//       throw new Error(`recordOutgoingTransfer: expected status=pending, got ${record.status}`)
//     }
//     await this.transactions.set(transactionKey(record.recipientNoteHashInner), record)
//   }

//   async getTransactionRecord(
//     recipientNoteHashInner: string,
//   ): Promise<TransactionRecord | undefined> {
//     const raw = await this.transactions.getAsync(transactionKey(recipientNoteHashInner))
//     if (!raw) return undefined
//     return TransactionRecordSchema.parse(raw)
//   }

// //   // -----------------------------------------------------------------------
// //   // Annotations
// //   // -----------------------------------------------------------------------

//   async getAnnotation(noteHashInner: string): Promise<NoteAnnotation | undefined> {
//     const raw = await this.annotations.getAsync(annotationKey(noteHashInner))
//     if (!raw) return undefined
//     return NoteAnnotationSchema.parse(raw)
//   }

//   /**
//    * Mark a note as authoritative based on a verified receipt.
//    *
//    * Annotations are keyed by `noteHashInner` (reorg-stable) rather than
//    * `noteIndex` (ephemeral tree position that changes on reorg).
//    *
//    *  1. Look up note facts from NoteSource.
//    *  2. Look up receipt by `noteHashInner` (receipt is keyed by noteHashInner).
//    *  3. Check existing annotation — idempotent if already annotated as receipt,
//    *     reject if annotated with a *different* provenance.
//    *  4. Amount binding.
//    *  5. Verify recipientUserId targets this DB's owner (if configured).
//    *  6. Verify ECDSA P256 signature over canonical payload.
//    *  7. Verify pubkey ↔ senderKeyHash consistency.
//    *  8. (in transaction) Upsert annotation.
//    *
//    * Throws on any binding or signature failure.
//    */
//   async markNoteAuthoritativeByReceipt(args: { noteIndex: bigint }): Promise<void> {
//     const note = await this.findNoteOrThrow(args.noteIndex)

//     const receipt = await this.receipts.getAsync(receiptKey(note.noteHashInner))
//     if (!receipt) {
//       throw new Error(`Receipt not found for noteHashInner: ${note.noteHashInner}`)
//     }

//     const existing = await this.annotations.getAsync(annotationKey(note.noteHashInner))
//     if (existing) {
//       if (existing.provenanceType === ProvenanceType.Receipt) {
//         return
//       }
//       throw new Error(
//         `Note already annotated: hash=${note.noteHashInner} provenance=${existing.provenanceType}`,
//       )
//     }

//     if (receipt.amount !== note.amount.toString()) {
//       throw new Error(`Amount mismatch: receipt=${receipt.amount} note=${note.amount}`)
//     }

//     if (this.opts.recipientUserId && receipt.recipientUserId !== this.opts.recipientUserId) {
//       throw new Error(
//         `recipientUserId mismatch: receipt=${receipt.recipientUserId} expected=${this.opts.recipientUserId}`,
//       )
//     }

// //     const senderPubKey = pubKeyFromHex(receipt.senderPubKeyHex)
// //     const sig = ecdsaSigFromHex(receipt.ecdsaSigHex)

//     const payload = buildReceiptPayload({
//       noteHashInner: Fr.fromString(receipt.noteHashInner),
//       amount: BigInt(receipt.amount),
//       recipientUserId: Fr.fromString(receipt.recipientUserId),
//       senderTpkMHash: Fr.fromString(receipt.senderTpkMHash),
//       senderKeyHash: Fr.fromString(receipt.senderKeyHash),
//       l1BlockNumber: BigInt(receipt.l1BlockNumber),
//     })

// //     const sigValid = await verifyReceiptSignature(payload, senderPubKey, sig)
// //     if (!sigValid) {
// //       throw new Error("ECDSA P256 signature verification failed")
// //     }

//     const hashValid = await verifySenderKeyHashConsistency(
//       senderPubKey,
//       Fr.fromString(receipt.senderKeyHash),
//     )
//     if (!hashValid) {
//       throw new Error("pubkey ↔ senderKeyHash consistency check failed")
//     }

//     const annotation: NoteAnnotation = {
//       noteHashInner: note.noteHashInner,
//       authoritativeStatus: AuthoritativeStatus.Authoritative,
//       provenanceType: ProvenanceType.Receipt,
//       decidedAtCheckpoint: note.l2BlockNumber,
//       noteIndex: note.noteIndex.toString(),
//     }

//     await this.store.transactionAsync(async () => {
//       await this.annotations.set(annotationKey(note.noteHashInner), annotation)
//     })
//   }

//   /**
//    * Mark a note as authoritative deposit.
//    *
//    * If `depositKey` is provided, the corresponding `DepositRecord` is updated
//    * with the linked `noteHashInner` for traceability back to the L1 event.
//    */
//   async markNoteAuthoritativeDeposit(args: {
//     noteIndex: bigint
//     depositKey?: string
//   }): Promise<void> {
//     const note = await this.findNoteOrThrow(args.noteIndex)

//     const annotation: NoteAnnotation = {
//       noteHashInner: note.noteHashInner,
//       authoritativeStatus: AuthoritativeStatus.Authoritative,
//       provenanceType: ProvenanceType.Deposit,
//       decidedAtCheckpoint: note.l2BlockNumber,
//       noteIndex: note.noteIndex.toString(),
//     }

//     await this.store.transactionAsync(async () => {
//       await this.annotations.set(annotationKey(note.noteHashInner), annotation)

//       if (args.depositKey) {
//         const existing = await this.deposits.getAsync(args.depositKey)
//         if (existing) {
//           await this.deposits.set(args.depositKey, {
//             ...existing,
//             noteHashInner: note.noteHashInner,
//           })
//         }
//       }
//     })
//   }

//   // -----------------------------------------------------------------------
//   // Deposits
//   // -----------------------------------------------------------------------

//   /** Store or update a deposit record. Keyed by `depositKey` (messageKey:messageLeafIndex). */
//   async upsertDeposit(record: DepositRecord): Promise<void> {
//     DepositRecordSchema.parse(record)
//     await this.deposits.set(record.depositKey, record)
//   }

//   async getDeposit(key: string): Promise<DepositRecord | undefined> {
//     const raw = await this.deposits.getAsync(key)
//     if (!raw) return undefined
//     return DepositRecordSchema.parse(raw)
//   }

//   /** Update the L2 claim tx hash on an existing deposit record. */
//   async linkDepositToClaimTx(key: string, l2ClaimTxHash: string): Promise<void> {
//     const record = await this.deposits.getAsync(key)
//     if (!record) throw new Error(`Deposit not found: ${key}`)
//     await this.deposits.set(key, { ...record, l2ClaimTxHash })
//   }

//   /**
//    * Re-annotate deposit notes from L1 `DepositToAztecPrivate` events.
//    *
//    * Heuristic matching: for each L1 deposit event, find an un-annotated L2 note
//    * with matching amount, paired chronologically (earliest L1 event → earliest L2 note).
//    *
//    * Designed for full-reload scenarios where stored `DepositRecord`s may be lost.
//    */
//   async rehydrateDepositNotes(args: {
//     l1Events: L1DepositEvent[]
//   }): Promise<RehydrateDepositResult> {
//     const result: RehydrateDepositResult = { matched: 0, unmatched: 0, alreadyAnnotated: 0 }
//     const allNotes = await this.fetchNotes()

//     const activeUnannotated: NoteFacts[] = []
//     for (const note of allNotes) {
//       if (note.status !== NoteLiveness.Active) continue
//       const ann = await this.annotations.getAsync(annotationKey(note.noteHashInner))
//       if (ann) {
//         continue
//       }
//       activeUnannotated.push(note)
//     }

//     // Group L1 events by amount, sorted by l1BlockNumber within each group
//     const eventsByAmount = new Map<string, L1DepositEvent[]>()
//     for (const evt of [...args.l1Events].sort((a, b) =>
//       Number(a.l1BlockNumber - b.l1BlockNumber),
//     )) {
//       const key = evt.amount.toString()
//       if (!eventsByAmount.has(key)) eventsByAmount.set(key, [])
//       eventsByAmount.get(key)!.push(evt)
//     }

//     // Group un-annotated notes by amount, sorted by l2BlockNumber within each group
//     const notesByAmount = new Map<string, NoteFacts[]>()
//     for (const note of [...activeUnannotated].sort((a, b) => a.l2BlockNumber - b.l2BlockNumber)) {
//       const key = note.amount.toString()
//       if (!notesByAmount.has(key)) notesByAmount.set(key, [])
//       notesByAmount.get(key)!.push(note)
//     }

//     // Pair 1:1 by amount, chronological order
//     for (const [amountStr, events] of eventsByAmount) {
//       const notes = notesByAmount.get(amountStr) ?? []

//       for (let i = 0; i < events.length; i++) {
//         const evt = events[i]!
//         const note = notes[i]
//         if (!note) {
//           result.unmatched++
//           continue
//         }

//         const dKey = depositKey(evt.messageKey, evt.messageLeafIndex)
//         const depositRec: DepositRecord = {
//           depositKey: dKey,
//           l1BlockNumber: evt.l1BlockNumber.toString(),
//           amount: evt.amount.toString(),
//           messageKey: evt.messageKey,
//           messageLeafIndex: evt.messageLeafIndex.toString(),
//           claimSecretHash: evt.secretHashForL2MessageConsumption,
//           noteHashInner: note.noteHashInner,
//         }
//         await this.deposits.set(dKey, depositRec)

//         const annotation: NoteAnnotation = {
//           noteHashInner: note.noteHashInner,
//           authoritativeStatus: AuthoritativeStatus.Authoritative,
//           provenanceType: ProvenanceType.Deposit,
//           decidedAtCheckpoint: note.l2BlockNumber,
//           noteIndex: note.noteIndex.toString(),
//         }
//         await this.annotations.set(annotationKey(note.noteHashInner), annotation)
//         result.matched++
//       }
//     }

//     return result
//   }

//   // -----------------------------------------------------------------------
//   // SenderChangeEvent-based change note annotation
//   // -----------------------------------------------------------------------

//   /**
//    * Verify and annotate a sender's change note using a decoded `SenderChangeEvent`.
//    *
//    * Algorithm:
//    *  1. Verify ECDSA P256 signature over the sender-change payload.
//    *  2. Verify pubkey ↔ senderKeyHash consistency (if configured).
//    *  3. Locate the change note deterministically by `(txHash, noteRandomness)`.
//    *  4. Annotate as `ChangeDerived`.
//    *
//    * Returns the matched note on success, or `undefined` if no note matched yet
//    * (pending — note may not have synced to PXE yet).
//    */
//   async markChangeNoteAuthoritativeBySenderChangeEvent(args: {
//     decoded: DecodedSenderChangeEvent
//     meta: { txHash: string }
//   }): Promise<NoteFacts | undefined> {
//     const { decoded, meta } = args

//     // Sentinel event from a zero-change transfer (all-zero crypto blob).
//     if (isSentinelSenderChangeEvent(decoded)) {
//       return undefined
//     }

//     const senderKeyHash = await computeSenderKeyHash(decoded.senderPubKey)

//     const payload = buildSenderChangePayload({
//       recipientNoteHashInner: decoded.recipientNoteHashInner,
//       transferAmount: decoded.transferAmount,
//       noteRandomness: decoded.noteRandomness,
//       senderTpkMHash: decoded.senderTpkMHash,
//       senderKeyHash,
//       l1BlockNumber: decoded.l1BlockNumber,
//     })

//     const sigValid = await verifyReceiptSignature(payload, decoded.senderPubKey, decoded.ecdsaSig)
//     if (!sigValid) {
//       throw new Error("SenderChangeEvent ECDSA P256 signature verification failed")
//     }

//     if (this.opts.senderKeyHash) {
//       const hashValid = await verifySenderKeyHashConsistency(
//         decoded.senderPubKey,
//         Fr.fromString(this.opts.senderKeyHash),
//       )
//       if (!hashValid) {
//         throw new Error("SenderChangeEvent pubkey ↔ senderKeyHash consistency check failed")
//       }
//     }

//     const allNotes = await this.fetchNotes()
//     const changeNote = allNotes.find(
//       (n) =>
//         n.status === NoteLiveness.Active &&
//         n.txHash === meta.txHash &&
//         n.noteRandomness === decoded.noteRandomness.toString(),
//     )

//     if (!changeNote) {
//       return undefined
//     }

//     const existing = await this.annotations.getAsync(annotationKey(changeNote.noteHashInner))
//     if (existing) {
//       if (existing.provenanceType === ProvenanceType.ChangeDerived) {
//         return changeNote
//       }
//       throw new Error(
//         `Note already annotated: hash=${changeNote.noteHashInner} provenance=${existing.provenanceType}`,
//       )
//     }

//     const annotation: NoteAnnotation = {
//       noteHashInner: changeNote.noteHashInner,
//       authoritativeStatus: AuthoritativeStatus.Authoritative,
//       provenanceType: ProvenanceType.ChangeDerived,
//       decidedAtCheckpoint: changeNote.l2BlockNumber,
//       noteIndex: changeNote.noteIndex.toString(),
//     }

//     await this.store.transactionAsync(async () => {
//       await this.annotations.set(annotationKey(changeNote.noteHashInner), annotation)
//     })

//     return changeNote
//   }

//   // -----------------------------------------------------------------------
//   // Per-transaction value-conservation audit
//   // -----------------------------------------------------------------------

//   /**
//    * Verify conservation for a single transaction:
//    *   sum(spent_inputs) == sum(transferAmount across sender events) + sum(change note amounts)
//    *
//    * @param txHash - The transaction hash to audit.
//    * @param senderEvents - All decoded `SenderChangeEvent`s in this tx (from the sender's perspective).
//    *
//    * Throws if conservation is violated.
//    */
//   async auditTxConservation(args: {
//     txHash: string
//     senderEvents: Array<{ decoded: DecodedSenderChangeEvent }>
//     txNullifiers: string[]
//   }): Promise<void> {
//     const allNotes = await this.fetchNotes()

//     // S: sum of amounts of notes whose siloedNullifier matches a tx nullifier
//     const nullifierSet = new Set(args.txNullifiers)
//     let spentInputSum = 0n
//     for (const note of allNotes) {
//       if (nullifierSet.has(note.siloedNullifier)) {
//         spentInputSum += note.amount
//       }
//     }

//     // T: sum of transferAmount across all SenderChangeEvents in this tx
//     let transferSum = 0n
//     for (const evt of args.senderEvents) {
//       transferSum += evt.decoded.transferAmount
//     }

//     // C: sum of change note amounts located by (txHash, noteRandomness)
//     let changeSum = 0n
//     for (const evt of args.senderEvents) {
//       const changeNote = allNotes.find(
//         (n) =>
//           n.txHash === args.txHash &&
//           n.noteRandomness === evt.decoded.noteRandomness.toString() &&
//           n.status === NoteLiveness.Active,
//       )
//       if (changeNote) {
//         changeSum += changeNote.amount
//       }
//     }

//     if (spentInputSum !== transferSum + changeSum) {
//       throw new Error(
//         `Conservation violation: spent=${spentInputSum} != transfer=${transferSum} + change=${changeSum} (tx=${args.txHash})`,
//       )
//     }
//   }

//   // -----------------------------------------------------------------------
//   // Full-reload rehydration
//   // -----------------------------------------------------------------------

//   /**
//    * Re-annotate sender change notes from on-chain `SenderChangeEvent`s.
//    *
//    * Designed for full-reload scenarios (PXE + KV wiped, re-synced from chain).
//    * Fetches all sender-change events in the given block range, verifies each,
//    * and tries to locate + annotate the corresponding change note.
//    */
//   async rehydrateSenderChangeNotes(args: {
//     events: Array<{
//       decoded: DecodedSenderChangeEvent
//       meta: { txHash: string; l2BlockNumber: number }
//     }>
//   }): Promise<RehydrateResult> {
//     const result: RehydrateResult = { annotated: 0, pending: 0, failed: 0 }

//     for (const event of args.events) {
//       try {
//         const note = await this.markChangeNoteAuthoritativeBySenderChangeEvent({
//           decoded: event.decoded,
//           meta: { txHash: event.meta.txHash },
//         })

//         if (note) {
//           result.annotated++
//         } else {
//           result.pending++
//         }
//       } catch {
//         result.failed++
//       }
//     }

//     return result
//   }

//   // -----------------------------------------------------------------------
//   // Reorg handling
//   // -----------------------------------------------------------------------

//   /**
//    * Delete all annotations whose `decidedAtCheckpoint` is strictly above
//    * `blockNumber`. Call this synchronously with PXE's `chain-pruned` handler
//    * before re-sync begins.
//    *
//    * Receipts are never deleted — they are signed artifacts independent of
//    * chain state.
//    */
//   async rollbackToBlock(blockNumber: number): Promise<void> {
//     await this.store.transactionAsync(async () => {
//       for await (const [key, ann] of this.annotations.entriesAsync()) {
//         if (ann.decidedAtCheckpoint > blockNumber) {
//           await this.annotations.delete(key)
//         }
//       }
//     })
//   }

// //   // -----------------------------------------------------------------------
// //   // Balance computation
// //   // -----------------------------------------------------------------------

//   /**
//    * Recompute balances from source-of-truth state.
//    *
//    * - `uxSpendable`: sum of all **active** notes (PXE view).
//    * - `authoritativeSpendable`: sum of **active** notes whose `noteHashInner`
//    *   has an annotation with `authoritative` status.
//    *
//    * Un-annotated notes are implicitly `unknown` and excluded from
//    * `authoritativeSpendable`.
//    */
//   async computeBalances(): Promise<BalanceResult> {
//     const allNotes = await this.fetchNotes()

//     let uxSpendable = 0n
//     let authoritativeSpendable = 0n
//     const seenAuth = new Set<string>()

// //     for (const note of allNotes) {
// //       if (note.status !== NoteLiveness.Active) continue
// //       uxSpendable += note.amount

//       if (seenAuth.has(note.noteHashInner)) continue
//       const annotation = await this.annotations.getAsync(annotationKey(note.noteHashInner))
//       if (annotation && annotation.authoritativeStatus === AuthoritativeStatus.Authoritative) {
//         authoritativeSpendable += note.amount
//         seenAuth.add(note.noteHashInner)
//       }
//     }

// //     return { uxSpendable, authoritativeSpendable }
// //   }
// // }
