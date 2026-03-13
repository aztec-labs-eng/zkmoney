import { Fr } from "@aztec/foundation/curves/bn254"
import type {
  AztecAsyncKVStore,
  AztecAsyncMap,
  AztecAsyncSingleton,
} from "@aztec/kv-store/interfaces"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"

import { computeUintNoteHashInner } from "./noteHash.js"
import type { NoteLogSource } from "./dataSource.js"
import {
  buildReceiptPayload,
  buildSenderChangePayload,
  encodeTransferCapsule,
  pubKeyFromHex,
  pubKeyToHex,
  ecdsaSigFromHex,
  ecdsaSigToHex,
  verifySenderKeyHashConsistency,
  computeSenderKeyHash,
  isSentinelSenderEvent,
  type AssertionProvider,
  type DecodedRecipientEvent,
  type DecodedSenderEvent,
} from "./receiptCrypto.js"
import {
  AuthoritativeStatus,
  type BalanceResult,
  type DepositRecord,
  DepositRecordSchema,
  type L1DepositEvent,
  type NoteAnnotation,
  NoteAnnotationSchema,
  NoteLiveness,
  type NoteFacts,
  ProvenanceType,
  type ReceiptRecord,
  ReceiptRecordSchema,
  type RehydrateDepositResult,
  type RehydrateResult,
} from "./types.js"

export const PRIVATE_BALANCES_SLOT = new Fr(7n)

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function annotationKey(noteHashInner: string): string {
  return noteHashInner
}

function receiptKey(noteHashInner: string): string {
  return noteHashInner
}

function depositKey(messageKey: string, messageLeafIndex: bigint | string): string {
  return `${messageKey}:${messageLeafIndex}`
}

// ---------------------------------------------------------------------------
// AttestedLedger
// ---------------------------------------------------------------------------

/** Minimal interface for fetching the current L1 block number. */
export interface L1BlockNumberSource {
  getBlockNumber(): Promise<bigint>
}

export interface AttestedLedgerOpts {
  scope?: AztecAddress
  token?: AztecAddress
  /** Expected sender key hash (Fr hex) for verifying SenderEvent signatures. */
  senderKeyHash?: string
  /** Sender's Aztec master tagging public key hash (Fr hex). Required for capsule building. */
  tpkMHash?: string
  /** L1 data source for fetching the latest L1 block number. Used in capsule building. */
  l1BlockNumberSource?: L1BlockNumberSource
}

export class AttestedLedger {
  private readonly annotations: AztecAsyncMap<string, NoteAnnotation>
  private readonly receipts: AztecAsyncMap<string, ReceiptRecord>
  private readonly deposits: AztecAsyncMap<string, DepositRecord>
  private readonly lastAnnotatedBlock: AztecAsyncSingleton<number>
  private readonly provider: AssertionProvider

  constructor(
    private readonly store: AztecAsyncKVStore,
    private readonly noteSource: NoteLogSource,
    provider: AssertionProvider,
    private readonly opts: AttestedLedgerOpts = {},
  ) {
    const prefix =
      opts.scope && opts.token ? `${opts.scope.toString()}:${opts.token.toString()}` : "default"

    this.annotations = store.openMap<string, NoteAnnotation>(`ll:note_annotations:${prefix}`)
    this.receipts = store.openMap<string, ReceiptRecord>(`ll:receipts:${prefix}`)
    this.deposits = store.openMap<string, DepositRecord>(`ll:deposits:${prefix}`)
    this.lastAnnotatedBlock = store.openSingleton<number>(`ll:last_annotated_block:${prefix}`)

    this.provider = provider
  }

  // -----------------------------------------------------------------------
  // Internal helpers
  // -----------------------------------------------------------------------

  private async fetchNotes() {
    return this.noteSource.getNotes({
      token: this.opts.token!,
      scope: this.opts.scope!,
    })
  }

  private async findNoteByHashOrThrow(noteHashInner: string) {
    const allNotes = await this.fetchNotes()
    const note = allNotes.find((n) => n.noteHashInner === noteHashInner)
    if (!note) {
      throw new Error(`Note not found in NoteSource: noteHashInner=${noteHashInner}`)
    }
    return note
  }

  // -----------------------------------------------------------------------
  // Receipts
  // -----------------------------------------------------------------------

  /** Store a receipt record. Idempotent for the same `noteHashInner`. */
  async upsertReceipt(receipt: ReceiptRecord): Promise<void> {
    ReceiptRecordSchema.parse(receipt)
    await this.receipts.set(receiptKey(receipt.noteHashInner), receipt)
  }

  async getReceipt(noteHashInner: string): Promise<ReceiptRecord | undefined> {
    const raw = await this.receipts.getAsync(receiptKey(noteHashInner))
    if (!raw) return undefined
    return ReceiptRecordSchema.parse(raw)
  }

  // -----------------------------------------------------------------------
  // Annotations
  // -----------------------------------------------------------------------

  async getAnnotation(noteHashInner: string): Promise<NoteAnnotation | undefined> {
    const raw = await this.annotations.getAsync(annotationKey(noteHashInner))
    if (!raw) return undefined
    return NoteAnnotationSchema.parse(raw)
  }

  /**
   * Mark a note as authoritative based on a verified receipt.
   *
   * Annotations are keyed by `noteHashInner` (reorg-stable) rather than
   * `noteIndex` (ephemeral tree position that changes on reorg).
   *
   *  1. Look up note facts from NoteSource.
   *  2. Look up receipt by `noteHashInner` (receipt is keyed by noteHashInner).
   *  3. Check existing annotation — idempotent if already annotated as receipt,
   *     reject if annotated with a *different* provenance.
   *  4. Amount binding.
   *  5. Verify assertion signature over canonical payload.
   *  7. Verify pubkey ↔ senderKeyHash consistency.
   *  8. (in transaction) Upsert annotation.
   *
   * Throws on any binding or signature failure.
   */
  async markNoteAuthoritativeByRecipient(args: { noteHashInner: string }): Promise<void> {
    const note = await this.findNoteByHashOrThrow(args.noteHashInner)

    const receipt = await this.receipts.getAsync(receiptKey(note.noteHashInner))
    if (!receipt) {
      throw new Error(`Receipt not found for noteHashInner: ${note.noteHashInner}`)
    }

    const existing = await this.annotations.getAsync(annotationKey(note.noteHashInner))
    if (existing) {
      if (existing.provenanceType === ProvenanceType.Receipt) {
        return
      }
      throw new Error(
        `Note already annotated: hash=${note.noteHashInner} provenance=${existing.provenanceType}`,
      )
    }

    if (receipt.amount !== note.amount.toString()) {
      throw new Error(`Amount mismatch: receipt=${receipt.amount} note=${note.amount}`)
    }

    const senderPubKey = pubKeyFromHex(receipt.senderPubKeyHex)
    const sig = ecdsaSigFromHex(receipt.ecdsaSigHex)

    const payload = buildReceiptPayload({
      noteHashInner: Fr.fromString(receipt.noteHashInner),
      amount: BigInt(receipt.amount),
      senderTpkMHash: Fr.fromString(receipt.senderTpkMHash),
      senderKeyHash: Fr.fromString(receipt.senderKeyHash),
      l1BlockNumber: BigInt(receipt.l1BlockNumber),
    })

    const sigValid = await this.provider.verify(payload, senderPubKey, sig)
    if (!sigValid) {
      throw new Error("Assertion signature verification failed")
    }

    const hashValid = await verifySenderKeyHashConsistency(
      senderPubKey,
      Fr.fromString(receipt.senderKeyHash),
    )
    if (!hashValid) {
      throw new Error("pubkey ↔ senderKeyHash consistency check failed")
    }

    const annotation: NoteAnnotation = {
      noteHashInner: note.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.Receipt,
      decidedAtL2Block: note.l2BlockNumber,
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(annotationKey(note.noteHashInner), annotation)
    })
  }

  /**
   * Mark a note as authoritative deposit.
   *
   * If `depositKey` is provided, the corresponding `DepositRecord` is updated
   * with the linked `noteHashInner` for traceability back to the L1 event.
   */
  async markNoteAuthoritativeDeposit(args: {
    noteHashInner: string
    depositKey?: string
  }): Promise<void> {
    const note = await this.findNoteByHashOrThrow(args.noteHashInner)

    const annotation: NoteAnnotation = {
      noteHashInner: note.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.Deposit,
      decidedAtL2Block: note.l2BlockNumber,
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(annotationKey(note.noteHashInner), annotation)

      if (args.depositKey) {
        const existing = await this.deposits.getAsync(args.depositKey)
        if (existing) {
          await this.deposits.set(args.depositKey, {
            ...existing,
            noteHashInner: note.noteHashInner,
          })
        }
      }
    })
  }

  // -----------------------------------------------------------------------
  // Deposits
  // -----------------------------------------------------------------------

  /** Store or update a deposit record. Keyed by `depositKey` (messageKey:messageLeafIndex). */
  async upsertDeposit(record: DepositRecord): Promise<void> {
    DepositRecordSchema.parse(record)
    await this.deposits.set(record.depositKey, record)
  }

  async getDeposit(key: string): Promise<DepositRecord | undefined> {
    const raw = await this.deposits.getAsync(key)
    if (!raw) return undefined
    return DepositRecordSchema.parse(raw)
  }

  /** Update the L2 claim tx hash on an existing deposit record. */
  async linkDepositToClaimTx(key: string, l2ClaimTxHash: string): Promise<void> {
    const record = await this.deposits.getAsync(key)
    if (!record) throw new Error(`Deposit not found: ${key}`)
    await this.deposits.set(key, { ...record, l2ClaimTxHash })
  }

  /**
   * Re-annotate deposit notes from L1 `DepositToAztecPrivate` events.
   *
   * Heuristic matching: for each L1 deposit event, find an un-annotated L2 note
   * with matching amount, paired chronologically (earliest L1 event → earliest L2 note).
   *
   * Designed for full-reload scenarios where stored `DepositRecord`s may be lost.
   */
  async rehydrateDepositNotes(args: {
    l1Events: L1DepositEvent[]
  }): Promise<RehydrateDepositResult> {
    const result: RehydrateDepositResult = { matched: 0, unmatched: 0, alreadyAnnotated: 0 }
    const allNotes = await this.fetchNotes()

    const activeUnannotated: NoteFacts[] = []
    for (const note of allNotes) {
      if (note.status !== NoteLiveness.Active) continue
      const ann = await this.annotations.getAsync(annotationKey(note.noteHashInner))
      if (ann) {
        continue
      }
      activeUnannotated.push(note)
    }

    // Group L1 events by amount, sorted by l1BlockNumber within each group
    const eventsByAmount = new Map<string, L1DepositEvent[]>()
    for (const evt of [...args.l1Events].sort((a, b) =>
      Number(a.l1BlockNumber - b.l1BlockNumber),
    )) {
      const key = evt.amount.toString()
      if (!eventsByAmount.has(key)) eventsByAmount.set(key, [])
      eventsByAmount.get(key)!.push(evt)
    }

    // Group un-annotated notes by amount, sorted by l2BlockNumber within each group
    const notesByAmount = new Map<string, NoteFacts[]>()
    for (const note of [...activeUnannotated].sort((a, b) => a.l2BlockNumber - b.l2BlockNumber)) {
      const key = note.amount.toString()
      if (!notesByAmount.has(key)) notesByAmount.set(key, [])
      notesByAmount.get(key)!.push(note)
    }

    // Pair 1:1 by amount, chronological order
    for (const [amountStr, events] of eventsByAmount) {
      const notes = notesByAmount.get(amountStr) ?? []

      for (let i = 0; i < events.length; i++) {
        const evt = events[i]!
        const note = notes[i]
        if (!note) {
          result.unmatched++
          continue
        }

        const dKey = depositKey(evt.messageKey, evt.messageLeafIndex)
        const depositRec: DepositRecord = {
          depositKey: dKey,
          l1BlockNumber: evt.l1BlockNumber.toString(),
          amount: evt.amount.toString(),
          messageKey: evt.messageKey,
          messageLeafIndex: evt.messageLeafIndex.toString(),
          claimSecretHash: evt.secretHashForL2MessageConsumption,
          noteHashInner: note.noteHashInner,
        }
        await this.deposits.set(dKey, depositRec)

        const annotation: NoteAnnotation = {
          noteHashInner: note.noteHashInner,
          authoritativeStatus: AuthoritativeStatus.Authoritative,
          provenanceType: ProvenanceType.Deposit,
          decidedAtL2Block: note.l2BlockNumber,
        }
        await this.annotations.set(annotationKey(note.noteHashInner), annotation)
        result.matched++
      }
    }

    return result
  }

  // -----------------------------------------------------------------------
  // Capsule building
  // -----------------------------------------------------------------------

  /**
   * Build a signed 16-field transfer capsule for ObsidionToken's transfer_private_to_private.
   * Services call this instead of manually constructing capsules.
   *
   * Internally: builds receipt payload, signs with P256, builds sender change payload,
   * signs that too, calls encodeTransferCapsule.
   *
   * For zero-change transfers, omit senderNoteRandomness — sender crypto fields will be all zeros.
   */
  async buildTransferCapsule(args: {
    noteHashInner: Fr
    amount: bigint
    escrowAnchorHash?: Fr
    noteRandomness: Fr
    senderNoteRandomness?: Fr // omit for zero-change
    l1BlockNumber: bigint
  }): Promise<Fr[]> {
    if (!this.opts.tpkMHash) {
      throw new Error("tpkMHash is required for capsule building")
    }
    if (!this.opts.senderKeyHash) {
      throw new Error("senderKeyHash is required for capsule building")
    }

    const senderKeyHash = Fr.fromString(this.opts.senderKeyHash)
    const senderTpkMHash = Fr.fromString(this.opts.tpkMHash)

    const receiptPayload = buildReceiptPayload({
      noteHashInner: args.noteHashInner,
      amount: args.amount,
      escrowAnchorHash: args.escrowAnchorHash,
      senderTpkMHash,
      senderKeyHash,
      l1BlockNumber: args.l1BlockNumber,
    })

    const receiptSig = await this.provider.sign(receiptPayload)

    let senderPubKey: Buffer | undefined
    let senderSig: Awaited<ReturnType<AssertionProvider["sign"]>> | undefined

    if (args.senderNoteRandomness) {
      const senderPayload = buildSenderChangePayload({
        recipientNoteHashInner: args.noteHashInner,
        transferAmount: args.amount,
        noteRandomness: args.senderNoteRandomness,
        senderTpkMHash,
        senderKeyHash,
        l1BlockNumber: args.l1BlockNumber,
      })

      senderSig = await this.provider.sign(senderPayload)
      senderPubKey = this.provider.publicKey
    }

    return encodeTransferCapsule({
      noteHashInner: args.noteHashInner,
      amount: args.amount,
      escrowAnchorHash: args.escrowAnchorHash,
      noteRandomness: args.noteRandomness,
      senderTpkMHash,
      l1BlockNumber: args.l1BlockNumber,
      receiptPubKey: this.provider.publicKey,
      receiptSig,
      senderPubKey,
      senderSig,
    })
  }

  /**
   * Build capsule data for a paylink transfer (deposit/claim/refund).
   * Precomputes noteHashInner internally from the recipient address and randomness.
   */
  async buildPaylinkCapsuleData(args: {
    amount: bigint
    recipientAddress: AztecAddress
    noteRandomness: Fr
    escrowAnchorHash?: Fr
    senderNoteRandomness?: Fr
  }): Promise<{ capsuleData: Fr[]; noteHashInner: Fr }> {
    const noteHashInner = await computeUintNoteHashInner({
      amount: args.amount,
      owner: args.recipientAddress,
      storageSlot: PRIVATE_BALANCES_SLOT,
      randomness: args.noteRandomness,
    })

    const l1BlockNumber = this.opts.l1BlockNumberSource
      ? await this.opts.l1BlockNumberSource.getBlockNumber()
      : 0n

    const capsuleData = await this.buildTransferCapsule({
      noteHashInner,
      amount: args.amount,
      escrowAnchorHash: args.escrowAnchorHash,
      noteRandomness: args.noteRandomness,
      senderNoteRandomness: args.senderNoteRandomness,
      l1BlockNumber,
    })

    return { capsuleData, noteHashInner }
  }

  /**
   * Resolve the deposit note sitting in an escrow contract.
   *
   * Queries the NoteLogSource (PXE) for notes scoped to `escrowAddress` on the
   * configured token. Returns the first active note's `noteHashInner` (which
   * becomes the `escrowAnchorHash` for claim/refund capsules) and `amount`.
   *
   * Requires `opts.token` to be set. The caller must have consumed the escrow's
   * note into their PXE beforehand (via `reconstructPaylinkContractAndConsumeNote`).
   */
  async resolveEscrowNote(escrowAddress: AztecAddress): Promise<{
    escrowAnchorHash: Fr
    amount: bigint
  }> {
    if (!this.opts.token) {
      throw new Error("opts.token is required to resolve escrow notes")
    }

    const notes = await this.noteSource.getNotes({
      token: this.opts.token,
      scope: escrowAddress,
    })

    const activeNote = notes.find((n) => n.status === NoteLiveness.Active)
    if (!activeNote) {
      throw new Error(
        `No active deposit note found for escrow ${escrowAddress.toString()} on token ${this.opts.token.toString()}`,
      )
    }

    return {
      escrowAnchorHash: Fr.fromString(activeNote.noteHashInner),
      amount: activeNote.amount,
    }
  }

  // -----------------------------------------------------------------------
  // Paylink verification
  // -----------------------------------------------------------------------

  /**
   * Mark a note as authoritative via two-step paylink claim verification.
   *
   * Step 1: Verify the claimer's own RecipientEvent receipt (same as markNoteAuthoritativeByRecipient).
   * Step 2: Verify the deposit-time RecipientEvent from the escrow's logs.
   *   - depositRecipientEvent.noteHashInner must match the claim receipt's escrowAnchorHash
   *   - depositRecipientEvent's P256 signature must be valid
   *   - depositRecipientEvent's senderKeyHash must be consistent with its pubkey
   *
   * Throws on any verification failure.
   */
  async markNoteAuthoritativeByPaylinkClaim(args: {
    noteHashInner: string
    depositRecipientEvent: DecodedRecipientEvent
  }): Promise<void> {
    const note = await this.findNoteByHashOrThrow(args.noteHashInner)

    const receipt = await this.receipts.getAsync(receiptKey(note.noteHashInner))
    if (!receipt) {
      throw new Error(`Receipt not found for noteHashInner: ${note.noteHashInner}`)
    }

    const existing = await this.annotations.getAsync(annotationKey(note.noteHashInner))
    if (existing) {
      if (existing.provenanceType === ProvenanceType.PaylinkClaim) {
        return
      }
      throw new Error(
        `Note already annotated: hash=${note.noteHashInner} provenance=${existing.provenanceType}`,
      )
    }

    if (receipt.amount !== note.amount.toString()) {
      throw new Error(`Amount mismatch: receipt=${receipt.amount} note=${note.amount}`)
    }

    // Step 1: verify claimer's receipt P256 signature
    const senderPubKey = pubKeyFromHex(receipt.senderPubKeyHex)
    const sig = ecdsaSigFromHex(receipt.ecdsaSigHex)

    const payload = buildReceiptPayload({
      noteHashInner: Fr.fromString(receipt.noteHashInner),
      amount: BigInt(receipt.amount),
      escrowAnchorHash: receipt.escrowAnchorHash
        ? Fr.fromString(receipt.escrowAnchorHash)
        : undefined,
      senderTpkMHash: Fr.fromString(receipt.senderTpkMHash),
      senderKeyHash: Fr.fromString(receipt.senderKeyHash),
      l1BlockNumber: BigInt(receipt.l1BlockNumber),
    })

    const sigValid = await this.provider.verify(payload, senderPubKey, sig)
    if (!sigValid) {
      throw new Error("Assertion signature verification failed")
    }

    const hashValid = await verifySenderKeyHashConsistency(
      senderPubKey,
      Fr.fromString(receipt.senderKeyHash),
    )
    if (!hashValid) {
      throw new Error("pubkey ↔ senderKeyHash consistency check failed")
    }

    // Step 2: verify deposit-time RecipientEvent
    const escrowAnchorHash = receipt.escrowAnchorHash
    if (!escrowAnchorHash || escrowAnchorHash === Fr.ZERO.toString()) {
      throw new Error(
        "escrowAnchorHash missing or zero — use markNoteAuthoritativeByRecipient for normal transfers",
      )
    }

    if (args.depositRecipientEvent.noteHashInner.toString() !== escrowAnchorHash) {
      throw new Error(
        `Deposit noteHashInner mismatch: event=${args.depositRecipientEvent.noteHashInner.toString()} expected=${escrowAnchorHash}`,
      )
    }

    const depositSenderKeyHash = await computeSenderKeyHash(args.depositRecipientEvent.senderPubKey)

    const depositPayload = buildReceiptPayload({
      noteHashInner: args.depositRecipientEvent.noteHashInner,
      amount: args.depositRecipientEvent.amount,
      escrowAnchorHash: args.depositRecipientEvent.escrowAnchorHash,
      senderTpkMHash: args.depositRecipientEvent.senderTpkMHash,
      senderKeyHash: depositSenderKeyHash,
      l1BlockNumber: args.depositRecipientEvent.l1BlockNumber,
    })

    const depositSigValid = await this.provider.verify(
      depositPayload,
      args.depositRecipientEvent.senderPubKey,
      args.depositRecipientEvent.ecdsaSig,
    )
    if (!depositSigValid) {
      throw new Error("Deposit RecipientEvent assertion signature verification failed")
    }

    const depositHashValid = await verifySenderKeyHashConsistency(
      args.depositRecipientEvent.senderPubKey,
      depositSenderKeyHash,
    )
    if (!depositHashValid) {
      throw new Error("Deposit pubkey ↔ senderKeyHash consistency check failed")
    }

    const annotation: NoteAnnotation = {
      noteHashInner: note.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.PaylinkClaim,
      decidedAtL2Block: note.l2BlockNumber,
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(annotationKey(note.noteHashInner), annotation)
    })
  }

  /**
   * Mark a note as authoritative via two-step paylink refund verification.
   *
   * Same as claim but annotates as `PaylinkRefund` and additionally verifies
   * that the refunder is the original depositor (deposit's senderKeyHash
   * matches this ledger's configured senderKeyHash).
   *
   * Throws on any verification failure.
   */
  async markNoteAuthoritativeByPaylinkRefund(args: {
    noteHashInner: string
    depositRecipientEvent: DecodedRecipientEvent
  }): Promise<void> {
    const note = await this.findNoteByHashOrThrow(args.noteHashInner)

    const receipt = await this.receipts.getAsync(receiptKey(note.noteHashInner))
    if (!receipt) {
      throw new Error(`Receipt not found for noteHashInner: ${note.noteHashInner}`)
    }

    const existing = await this.annotations.getAsync(annotationKey(note.noteHashInner))
    if (existing) {
      if (existing.provenanceType === ProvenanceType.PaylinkRefund) {
        return
      }
      throw new Error(
        `Note already annotated: hash=${note.noteHashInner} provenance=${existing.provenanceType}`,
      )
    }

    if (receipt.amount !== note.amount.toString()) {
      throw new Error(`Amount mismatch: receipt=${receipt.amount} note=${note.amount}`)
    }

    // Step 1: verify refunder's receipt P256 signature
    const senderPubKey = pubKeyFromHex(receipt.senderPubKeyHex)
    const sig = ecdsaSigFromHex(receipt.ecdsaSigHex)

    const payload = buildReceiptPayload({
      noteHashInner: Fr.fromString(receipt.noteHashInner),
      amount: BigInt(receipt.amount),
      escrowAnchorHash: receipt.escrowAnchorHash
        ? Fr.fromString(receipt.escrowAnchorHash)
        : undefined,
      senderTpkMHash: Fr.fromString(receipt.senderTpkMHash),
      senderKeyHash: Fr.fromString(receipt.senderKeyHash),
      l1BlockNumber: BigInt(receipt.l1BlockNumber),
    })

    const sigValid = await this.provider.verify(payload, senderPubKey, sig)
    if (!sigValid) {
      throw new Error("Assertion signature verification failed")
    }

    const hashValid = await verifySenderKeyHashConsistency(
      senderPubKey,
      Fr.fromString(receipt.senderKeyHash),
    )
    if (!hashValid) {
      throw new Error("pubkey ↔ senderKeyHash consistency check failed")
    }

    // Step 2: verify deposit-time RecipientEvent
    const escrowAnchorHash = receipt.escrowAnchorHash
    if (!escrowAnchorHash || escrowAnchorHash === Fr.ZERO.toString()) {
      throw new Error(
        "escrowAnchorHash missing or zero — use markNoteAuthoritativeByRecipient for normal transfers",
      )
    }

    if (args.depositRecipientEvent.noteHashInner.toString() !== escrowAnchorHash) {
      throw new Error(
        `Deposit noteHashInner mismatch: event=${args.depositRecipientEvent.noteHashInner.toString()} expected=${escrowAnchorHash}`,
      )
    }

    const depositSenderKeyHash = await computeSenderKeyHash(args.depositRecipientEvent.senderPubKey)

    const depositPayload = buildReceiptPayload({
      noteHashInner: args.depositRecipientEvent.noteHashInner,
      amount: args.depositRecipientEvent.amount,
      escrowAnchorHash: args.depositRecipientEvent.escrowAnchorHash,
      senderTpkMHash: args.depositRecipientEvent.senderTpkMHash,
      senderKeyHash: depositSenderKeyHash,
      l1BlockNumber: args.depositRecipientEvent.l1BlockNumber,
    })

    const depositSigValid = await this.provider.verify(
      depositPayload,
      args.depositRecipientEvent.senderPubKey,
      args.depositRecipientEvent.ecdsaSig,
    )
    if (!depositSigValid) {
      throw new Error("Deposit RecipientEvent assertion signature verification failed")
    }

    const depositHashValid = await verifySenderKeyHashConsistency(
      args.depositRecipientEvent.senderPubKey,
      depositSenderKeyHash,
    )
    if (!depositHashValid) {
      throw new Error("Deposit pubkey ↔ senderKeyHash consistency check failed")
    }

    // Refund-specific: verify refunder is the original depositor
    if (this.opts.senderKeyHash && depositSenderKeyHash.toString() !== this.opts.senderKeyHash) {
      throw new Error("Refunder is not the original depositor")
    }

    const annotation: NoteAnnotation = {
      noteHashInner: note.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.PaylinkRefund,
      decidedAtL2Block: note.l2BlockNumber,
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(annotationKey(note.noteHashInner), annotation)
    })
  }

  // -----------------------------------------------------------------------
  // SenderEvent-based change note annotation
  // -----------------------------------------------------------------------

  /**
   * Verify and annotate a sender's change note using a decoded `SenderEvent`.
   *
   * Algorithm:
   *  1. Verify assertion signature over the sender-change payload.
   *  2. Verify pubkey ↔ senderKeyHash consistency (if configured).
   *  3. Locate the change note deterministically by `(txHash, noteRandomness)`.
   *  4. Annotate as `ChangeDerived`.
   *
   * Returns the matched note on success, or `undefined` if no note matched yet
   * (pending — note may not have synced to PXE yet).
   */
  async markChangeNoteAuthoritativeBySenderEvent(args: {
    decoded: DecodedSenderEvent
    meta: { txHash: string }
  }): Promise<NoteFacts | undefined> {
    const { decoded, meta } = args

    // Sentinel event from a zero-change transfer (all-zero crypto blob).
    if (isSentinelSenderEvent(decoded)) {
      return undefined
    }

    const senderKeyHash = await computeSenderKeyHash(decoded.senderPubKey)

    const payload = buildSenderChangePayload({
      recipientNoteHashInner: decoded.recipientNoteHashInner,
      transferAmount: decoded.transferAmount,
      noteRandomness: decoded.noteRandomness,
      senderTpkMHash: decoded.senderTpkMHash,
      senderKeyHash,
      l1BlockNumber: decoded.l1BlockNumber,
    })

    const sigValid = await this.provider.verify(payload, decoded.senderPubKey, decoded.ecdsaSig)
    if (!sigValid) {
      throw new Error("SenderEvent assertion signature verification failed")
    }

    if (this.opts.senderKeyHash) {
      const hashValid = await verifySenderKeyHashConsistency(
        decoded.senderPubKey,
        Fr.fromString(this.opts.senderKeyHash),
      )
      if (!hashValid) {
        throw new Error("SenderEvent pubkey ↔ senderKeyHash consistency check failed")
      }
    }

    const allNotes = await this.fetchNotes()
    const changeNote = allNotes.find(
      (n) =>
        n.status === NoteLiveness.Active &&
        n.txHash === meta.txHash &&
        n.noteRandomness === decoded.noteRandomness.toString(),
    )

    if (!changeNote) {
      return undefined
    }

    const existing = await this.annotations.getAsync(annotationKey(changeNote.noteHashInner))
    if (existing) {
      if (existing.provenanceType === ProvenanceType.ChangeDerived) {
        return changeNote
      }
      throw new Error(
        `Note already annotated: hash=${changeNote.noteHashInner} provenance=${existing.provenanceType}`,
      )
    }

    const annotation: NoteAnnotation = {
      noteHashInner: changeNote.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.ChangeDerived,
      decidedAtL2Block: changeNote.l2BlockNumber,
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(annotationKey(changeNote.noteHashInner), annotation)
    })

    return changeNote
  }

  // -----------------------------------------------------------------------
  // Per-transaction value-conservation audit
  // -----------------------------------------------------------------------

  /**
   * Verify conservation for a single transaction:
   *   sum(spent_inputs) == sum(transferAmount across sender events) + sum(change note amounts)
   *
   * @param txHash - The transaction hash to audit.
   * @param senderEvents - All decoded `SenderEvent`s in this tx (from the sender's perspective).
   *
   * Throws if conservation is violated.
   */
  async auditTxConservation(args: {
    txHash: string
    senderEvents: Array<{ decoded: DecodedSenderEvent }>
    txNullifiers: string[]
  }): Promise<void> {
    const allNotes = await this.fetchNotes()

    // S: sum of amounts of notes whose siloedNullifier matches a tx nullifier
    const nullifierSet = new Set(args.txNullifiers)
    let spentInputSum = 0n
    for (const note of allNotes) {
      if (nullifierSet.has(note.siloedNullifier)) {
        spentInputSum += note.amount
      }
    }

    // T: sum of transferAmount across all SenderEvents in this tx
    let transferSum = 0n
    for (const evt of args.senderEvents) {
      transferSum += evt.decoded.transferAmount
    }

    // C: sum of change note amounts located by (txHash, noteRandomness)
    let changeSum = 0n
    for (const evt of args.senderEvents) {
      const changeNote = allNotes.find(
        (n) =>
          n.txHash === args.txHash &&
          n.noteRandomness === evt.decoded.noteRandomness.toString() &&
          n.status === NoteLiveness.Active,
      )
      if (changeNote) {
        changeSum += changeNote.amount
      }
    }

    if (spentInputSum !== transferSum + changeSum) {
      throw new Error(
        `Conservation violation: spent=${spentInputSum} != transfer=${transferSum} + change=${changeSum} (tx=${args.txHash})`,
      )
    }
  }

  // -----------------------------------------------------------------------
  // Full-reload rehydration
  // -----------------------------------------------------------------------

  /**
   * Re-annotate sender change notes from on-chain `SenderEvent`s.
   *
   * Designed for full-reload scenarios (PXE + KV wiped, re-synced from chain).
   * Fetches all sender events in the given block range, verifies each,
   * and tries to locate + annotate the corresponding change note.
   */
  async rehydrateSenderChangeNotes(args: {
    events: Array<{
      decoded: DecodedSenderEvent
      meta: { txHash: string; l2BlockNumber: number }
    }>
  }): Promise<RehydrateResult> {
    const result: RehydrateResult = { annotated: 0, pending: 0, failed: 0 }

    for (const event of args.events) {
      try {
        const note = await this.markChangeNoteAuthoritativeBySenderEvent({
          decoded: event.decoded,
          meta: { txHash: event.meta.txHash },
        })

        if (note) {
          result.annotated++
        } else {
          result.pending++
        }
      } catch {
        result.failed++
      }
    }

    return result
  }

  // -----------------------------------------------------------------------
  // Reorg handling
  // -----------------------------------------------------------------------

  /**
   * Delete all annotations whose `decidedAtL2Block` is strictly above
   * `blockNumber`. Call this synchronously with PXE's `chain-pruned` handler
   * before re-sync begins.
   *
   * Receipts are never deleted — they are signed artifacts independent of
   * chain state.
   *
   * ASSUMPTION: `blockNumber` is an L2 block number, not a checkpoint number.
   * Today these are 1:1, but once Aztec ships multi-block checkpoints (#17027),
   * if PXE's chain-pruned event switches to checkpoint-based numbering, the
   * caller must convert to the last L2 block in the surviving checkpoint.
   */
  async rollbackToBlock(blockNumber: number): Promise<void> {
    await this.store.transactionAsync(async () => {
      for await (const [key, ann] of this.annotations.entriesAsync()) {
        if (ann.decidedAtL2Block > blockNumber) {
          await this.annotations.delete(key)
        }
      }
      await this.lastAnnotatedBlock.set(blockNumber)
    })
  }

  /** Reset the sync high-water mark without touching annotations. Test-only. */
  async resetSyncState(): Promise<void> {
    await this.lastAnnotatedBlock.set(0)
  }

  /** Dump all KV store contents for support/debug export. */
  async dumpStore(): Promise<{
    lastAnnotatedBlock: number | undefined
    annotations: Record<string, NoteAnnotation>
    receipts: Record<string, ReceiptRecord>
    deposits: Record<string, DepositRecord>
  }> {
    const annotations: Record<string, NoteAnnotation> = {}
    for await (const [key, val] of this.annotations.entriesAsync()) {
      annotations[key] = val
    }

    const receipts: Record<string, ReceiptRecord> = {}
    for await (const [key, val] of this.receipts.entriesAsync()) {
      receipts[key] = val
    }

    const deposits: Record<string, DepositRecord> = {}
    for await (const [key, val] of this.deposits.entriesAsync()) {
      deposits[key] = val
    }

    const lastAnnotatedBlock = (await this.lastAnnotatedBlock.getAsync()) ?? undefined

    return { lastAnnotatedBlock, annotations, receipts, deposits }
  }

  // -----------------------------------------------------------------------
  // Note annotation sync
  // -----------------------------------------------------------------------

  /**
   * Annotate newly discovered notes from on-chain events.
   *
   * Uses a high-water mark (`lastAnnotatedBlock`) to only fetch events from
   * blocks that haven't been processed yet. For each unannotated active note
   * in the new block range:
   *
   * 1. Try to find a matching `RecipientEvent` — if found and P256-valid,
   *    annotate as `Receipt`.
   * 2. Try to match against `SenderEvent`s — if found and P256-valid,
   *    annotate as `ChangeDerived`.
   * 3. Otherwise leave unannotated (excluded from `balance`, protecting
   *    against soundness-bug phantom notes).
   *
   * No-op when the current block equals `lastAnnotatedBlock`.
   */
  async syncNewNoteAnnotations(): Promise<void> {
    if (!this.noteSource.getBlockNumber) return
    if (!this.opts.scope || !this.opts.token) return

    // Fetch notes first — this triggers PXE contract sync (syncContractNotes)
    // which downloads the latest blocks and discovers new notes/events.
    // We must call getBlockNumber AFTER fetchNotes so the block number
    // reflects the post-sync state; otherwise notes in newly synced blocks
    // would be filtered out by the toBlock bound.
    const allNotes = await this.fetchNotes()

    const currentBlock = await this.noteSource.getBlockNumber()
    const lastBlock = (await this.lastAnnotatedBlock.getAsync()) ?? 0

    if (currentBlock <= lastBlock) return

    const fromBlock = lastBlock + 1
    const toBlock = currentBlock
    const scopes = [this.opts.scope]

    // Find unannotated active notes in the new block range
    const unannotated: NoteFacts[] = []
    for (const note of allNotes) {
      if (note.status !== NoteLiveness.Active) continue
      if (note.l2BlockNumber < fromBlock || note.l2BlockNumber > toBlock) continue
      const ann = await this.annotations.getAsync(annotationKey(note.noteHashInner))
      if (ann) continue
      unannotated.push(note)
    }

    if (unannotated.length === 0) {
      await this.lastAnnotatedBlock.set(currentBlock)
      return
    }

    // Fetch all RecipientEvents and SenderEvents in parallel (2 PXE queries total).
    // PXE getPrivateEvents uses half-open intervals [fromBlock, toBlock), so we
    // pass toBlock + 1 to include events at exactly toBlock.
    const eventToBlock = toBlock + 1
    const recipientEventsPromise = this.noteSource.getRecipientEvents
      ? this.noteSource.getRecipientEvents({
          contractAddress: this.opts.token,
          fromBlock,
          toBlock: eventToBlock,
          scopes,
        })
      : Promise.resolve([] as DecodedRecipientEvent[])

    const senderEventsPromise = this.noteSource.getSenderEvents
      ? this.noteSource.getSenderEvents({
          contractAddress: this.opts.token,
          fromBlock,
          toBlock: eventToBlock,
          scopes,
        })
      : Promise.resolve([])

    const [recipientEvents, senderEvents] = await Promise.all([
      recipientEventsPromise,
      senderEventsPromise,
    ])

    // Build noteHashInner → event map for O(1) lookup
    const recipientEventMap = new Map<string, DecodedRecipientEvent>()
    for (const event of recipientEvents) {
      recipientEventMap.set(event.noteHashInner.toString(), event)
    }

    // Match unannotated notes against RecipientEvents
    for (const note of unannotated) {
      const event = recipientEventMap.get(note.noteHashInner)
      if (!event) continue
      try {
        const eventSenderKeyHash = await computeSenderKeyHash(event.senderPubKey)
        const payload = buildReceiptPayload({
          noteHashInner: event.noteHashInner,
          amount: event.amount,
          escrowAnchorHash: event.escrowAnchorHash,
          senderTpkMHash: event.senderTpkMHash,
          senderKeyHash: eventSenderKeyHash,
          l1BlockNumber: event.l1BlockNumber,
        })
        const sigValid = await this.provider.verify(payload, event.senderPubKey, event.ecdsaSig)
        if (!sigValid) continue

        const hashValid = await verifySenderKeyHashConsistency(
          event.senderPubKey,
          eventSenderKeyHash,
        )
        if (!hashValid) continue

        const receipt: ReceiptRecord = {
          noteHashInner: note.noteHashInner,
          amount: event.amount.toString(),
          senderTpkMHash: event.senderTpkMHash.toString(),
          senderKeyHash: eventSenderKeyHash.toString(),
          senderPubKeyHex: pubKeyToHex(event.senderPubKey),
          ecdsaSigHex: ecdsaSigToHex(event.ecdsaSig),
          l1BlockNumber: event.l1BlockNumber.toString(),
          verificationStatus: "valid",
        }
        await this.receipts.set(receiptKey(note.noteHashInner), receipt)

        const annotation: NoteAnnotation = {
          noteHashInner: note.noteHashInner,
          authoritativeStatus: AuthoritativeStatus.Authoritative,
          provenanceType: ProvenanceType.Receipt,
          decidedAtL2Block: note.l2BlockNumber,
        }
        await this.annotations.set(annotationKey(note.noteHashInner), annotation)
      } catch {
        // Skip notes that fail verification — they stay unannotated
      }
    }

    // Process SenderEvent matches for still-unannotated notes
    for (const { decoded, meta } of senderEvents) {
      try {
        await this.markChangeNoteAuthoritativeBySenderEvent({ decoded, meta })
      } catch {
        // Skip sender events that fail matching
      }
    }

    await this.lastAnnotatedBlock.set(currentBlock)
  }

  // -----------------------------------------------------------------------
  // Balance computation
  // -----------------------------------------------------------------------

  /**
   * Sync new note annotations, then recompute balances.
   *
   * - `balance`: sum of **active** notes that have an authoritative annotation
   *   (any provenance). Un-annotated notes (including phantom notes from
   *   soundness bugs) are excluded — no valid on-chain event can be produced
   *   for them, so they stay unannotated.
   * - `migratableBalance`: sum of active notes with L1-proven provenance
   *   (deposits). TBD — returns 0n for now.
   *
   * Staged notes (local pending tx notes) are included if annotated. Foreign
   * staged notes discovered via note tagging stay unannotated because
   * `syncNewNoteAnnotations` only annotates from verified on-chain events,
   * so they are safely excluded from `balance`.
   */
  async computeBalances(): Promise<BalanceResult> {
    await this.syncNewNoteAnnotations()

    const allNotes = await this.fetchNotes()

    let balance = 0n
    const seen = new Set<string>()

    for (const note of allNotes) {
      if (note.status !== NoteLiveness.Active) continue
      if (seen.has(note.noteHashInner)) continue

      const annotation = await this.annotations.getAsync(annotationKey(note.noteHashInner))
      if (annotation && annotation.authoritativeStatus === AuthoritativeStatus.Authoritative) {
        balance += note.amount
        seen.add(note.noteHashInner)
      }
    }

    return { balance, migratableBalance: 0n }
  }
}
