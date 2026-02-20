import { Fr } from "@aztec/foundation/curves/bn254"
import type { AztecAsyncKVStore, AztecAsyncMap } from "@aztec/kv-store/interfaces"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"

import type { NoteSource } from "./noteSource.js"
import {
  buildReceiptPayload,
  pointFromHex,
  schnorrSigFromHex,
  verifyReceiptSignature,
  verifyTpkMHashConsistency,
} from "./receiptCrypto.js"
import {
  AuthoritativeStatus,
  type BalanceResult,
  type NoteAnnotation,
  NoteAnnotationSchema,
  NoteLiveness,
  ProvenanceType,
  type ReceiptRecord,
  ReceiptRecordSchema,
} from "./types.js"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function noteKey(noteIndex: bigint): string {
  return noteIndex.toString()
}

function receiptKey(receiptId: string): string {
  return receiptId
}

// ---------------------------------------------------------------------------
// LocalLedgerDb
// ---------------------------------------------------------------------------

export interface LocalLedgerDbOpts {
  scope?: AztecAddress
  token?: AztecAddress
}

export class LocalLedgerDb {
  private readonly annotations: AztecAsyncMap<string, NoteAnnotation>
  private readonly receipts: AztecAsyncMap<string, ReceiptRecord>

  constructor(
    private readonly store: AztecAsyncKVStore,
    private readonly noteSource: NoteSource,
    private readonly opts: LocalLedgerDbOpts = {},
  ) {
    const prefix = opts.scope && opts.token
      ? `${opts.scope.toString()}:${opts.token.toString()}`
      : "default"

    this.annotations = store.openMap<string, NoteAnnotation>(
      `ll:note_annotations:${prefix}`,
    )
    this.receipts = store.openMap<string, ReceiptRecord>(
      `ll:receipts:${prefix}`,
    )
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

  private async findNoteOrThrow(noteIndex: bigint) {
    const allNotes = await this.fetchNotes()
    const note = allNotes.find((n) => n.noteIndex === noteIndex)
    if (!note) {
      throw new Error(
        `Note not found in NoteSource: index=${noteIndex}`,
      )
    }
    return note
  }

  // -----------------------------------------------------------------------
  // Receipts
  // -----------------------------------------------------------------------

  /** Store a receipt record. Idempotent for the same `receiptId`. */
  async upsertReceipt(receipt: ReceiptRecord): Promise<void> {
    ReceiptRecordSchema.parse(receipt)
    await this.receipts.set(receiptKey(receipt.receiptId), receipt)
  }

  async getReceipt(receiptId: string): Promise<ReceiptRecord | undefined> {
    const raw = await this.receipts.getAsync(receiptKey(receiptId))
    if (!raw) return undefined
    return ReceiptRecordSchema.parse(raw)
  }

  // -----------------------------------------------------------------------
  // Annotations
  // -----------------------------------------------------------------------

  async getAnnotation(noteIndex: bigint): Promise<NoteAnnotation | undefined> {
    const raw = await this.annotations.getAsync(noteKey(noteIndex))
    if (!raw) return undefined
    return NoteAnnotationSchema.parse(raw)
  }

  /**
   * Mark a note as authoritative based on a verified receipt.
   *
   * Validation (read-only) runs outside the transaction to avoid unhandled
   * rejection issues with IndexedDB's transaction lifecycle. Only the final
   * annotation write goes through `transactionAsync`.
   *
   *  1. Look up receipt by `receiptId`.
   *  2. Look up note facts from NoteSource.
   *  3. Verify note_hash_inner + amount binding.
   *  4. Verify Schnorr signature over canonical payload.
   *  5. Verify tpk_m ↔ tpk_m_hash consistency.
   *  6. (in transaction) Upsert annotation.
   *
   * Throws on any binding or signature failure.
   */
  async markNoteAuthoritativeByReceipt(args: {
    noteIndex: bigint
    receiptId: string
  }): Promise<void> {
    // --- Validation (outside transaction) ---

    const receipt = await this.receipts.getAsync(
      receiptKey(args.receiptId),
    )
    if (!receipt) {
      throw new Error(`Receipt not found: ${args.receiptId}`)
    }

    const note = await this.findNoteOrThrow(args.noteIndex)

    if (receipt.noteHashInner !== note.noteHashInner) {
      throw new Error(
        `note_hash_inner mismatch: receipt=${receipt.noteHashInner} note=${note.noteHashInner}`,
      )
    }
    if (receipt.amount !== note.amount.toString()) {
      throw new Error(
        `Amount mismatch: receipt=${receipt.amount} note=${note.amount}`,
      )
    }

    const payload = buildReceiptPayload({
      receiptId: Fr.fromString(receipt.receiptId),
      noteHashInner: Fr.fromString(receipt.noteHashInner),
      amount: BigInt(receipt.amount),
      recipientUserId: Fr.fromString(receipt.recipientUserId),
      senderTpkMHash: Fr.fromString(receipt.senderTpkMHash),
    })
    const senderTpkM = pointFromHex(receipt.senderTpkMHex)
    const sig = schnorrSigFromHex(receipt.schnorrSigHex)

    const sigValid = await verifyReceiptSignature(payload, senderTpkM, sig)
    if (!sigValid) {
      throw new Error("Schnorr signature verification failed")
    }

    const hashValid = await verifyTpkMHashConsistency(
      senderTpkM,
      Fr.fromString(receipt.senderTpkMHash),
    )
    if (!hashValid) {
      throw new Error("tpk_m ↔ tpk_m_hash consistency check failed")
    }

    // --- Write (inside transaction) ---

    const annotation: NoteAnnotation = {
      noteIndex: noteKey(args.noteIndex),
      noteHashInner: note.noteHashInner,
      receiptId: args.receiptId,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.Receipt,
      decidedAtCheckpoint: note.l2BlockNumber,
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(noteKey(args.noteIndex), annotation)
    })
  }

  /**
   * Mark a note as authoritative deposit (by caller intent).
   * For v0, no L1 event binding is required.
   */
  async markNoteAuthoritativeDeposit(args: {
    noteIndex: bigint
  }): Promise<void> {
    const note = await this.findNoteOrThrow(args.noteIndex)

    const annotation: NoteAnnotation = {
      noteIndex: noteKey(args.noteIndex),
      noteHashInner: note.noteHashInner,
      receiptId: note.receiptId,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.Deposit,
      decidedAtCheckpoint: note.l2BlockNumber,
    }
    await this.annotations.set(noteKey(args.noteIndex), annotation)
  }

  /**
   * Mark a note as a change note (authoritative, self-produced).
   * Change notes always have `receipt_id = 0`.
   */
  async markNoteChangeNote(args: { noteIndex: bigint }): Promise<void> {
    const note = await this.findNoteOrThrow(args.noteIndex)

    const annotation: NoteAnnotation = {
      noteIndex: noteKey(args.noteIndex),
      noteHashInner: note.noteHashInner,
      receiptId: note.receiptId,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.ChangeDerived,
      decidedAtCheckpoint: note.l2BlockNumber,
    }
    await this.annotations.set(noteKey(args.noteIndex), annotation)
  }

  // -----------------------------------------------------------------------
  // Balance computation
  // -----------------------------------------------------------------------

  /**
   * Recompute balances from source-of-truth state.
   *
   * - `uxSpendable`: sum of all **active** notes (PXE view).
   * - `authoritativeSpendable`: sum of **active** notes whose `noteIndex`
   *   has an annotation with `authoritative` status.
   *
   * Un-annotated notes are implicitly `unknown` and excluded from
   * `authoritativeSpendable`.
   */
  async computeBalances(): Promise<BalanceResult> {
    const allNotes = await this.fetchNotes()

    let uxSpendable = 0n
    let authoritativeSpendable = 0n

    for (const note of allNotes) {
      if (note.status !== NoteLiveness.Active) continue
      uxSpendable += note.amount

      const annotation = await this.annotations.getAsync(
        noteKey(note.noteIndex),
      )
      if (
        annotation &&
        annotation.authoritativeStatus === AuthoritativeStatus.Authoritative
      ) {
        authoritativeSpendable += note.amount
      }
    }

    return { uxSpendable, authoritativeSpendable }
  }
}
