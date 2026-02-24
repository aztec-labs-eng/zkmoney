import { Fr } from "@aztec/foundation/curves/bn254"
import type { AztecAsyncKVStore, AztecAsyncMap } from "@aztec/kv-store/interfaces"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"

import type { NoteLogSource } from "./dataSource.js"
import {
  buildReceiptPayload,
  pubKeyFromHex,
  ecdsaSigFromHex,
  verifyReceiptSignature,
  verifySenderKeyHashConsistency,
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
  type ReconcileResult,
  type TransactionRecord,
  TransactionRecordSchema,
  TransferVerificationStatus,
} from "./types.js"

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function annotationKey(noteHashInner: string): string {
  return noteHashInner
}

function receiptKey(noteHashInner: string): string {
  return noteHashInner
}

function transactionKey(recipientNoteHashInner: string): string {
  return recipientNoteHashInner
}

// ---------------------------------------------------------------------------
// LocalLedgerDb
// ---------------------------------------------------------------------------

export interface LocalLedgerDbOpts {
  scope?: AztecAddress
  token?: AztecAddress
  recipientUserId?: string
}

export class LocalLedgerDb {
  private readonly annotations: AztecAsyncMap<string, NoteAnnotation>
  private readonly receipts: AztecAsyncMap<string, ReceiptRecord>
  private readonly transactions: AztecAsyncMap<string, TransactionRecord>

  constructor(
    private readonly store: AztecAsyncKVStore,
    private readonly noteSource: NoteLogSource,
    private readonly opts: LocalLedgerDbOpts = {},
  ) {
    const prefix =
      opts.scope && opts.token ? `${opts.scope.toString()}:${opts.token.toString()}` : "default"

    this.annotations = store.openMap<string, NoteAnnotation>(`ll:note_annotations:${prefix}`)
    this.receipts = store.openMap<string, ReceiptRecord>(`ll:receipts:${prefix}`)
    this.transactions = store.openMap<string, TransactionRecord>(`ll:transactions:${prefix}`)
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
      throw new Error(`Note not found in NoteSource: index=${noteIndex}`)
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
  // Transaction records (sender-side outgoing transfer tracking)
  // -----------------------------------------------------------------------

  /**
   * Persist an outgoing transfer record. Called at send time (before mining)
   * so the record survives app restarts. Idempotent for the same `recipientNoteHashInner`.
   */
  async recordOutgoingTransfer(record: TransactionRecord): Promise<void> {
    TransactionRecordSchema.parse(record)
    if (record.status !== TransferVerificationStatus.Pending) {
      throw new Error(`recordOutgoingTransfer: expected status=pending, got ${record.status}`)
    }
    await this.transactions.set(transactionKey(record.recipientNoteHashInner), record)
  }

  async getTransactionRecord(recipientNoteHashInner: string): Promise<TransactionRecord | undefined> {
    const raw = await this.transactions.getAsync(transactionKey(recipientNoteHashInner))
    if (!raw) return undefined
    return TransactionRecordSchema.parse(raw)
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
   *  5. Verify recipientUserId targets this DB's owner (if configured).
   *  6. Verify ECDSA P256 signature over canonical payload.
   *  7. Verify pubkey ↔ senderKeyHash consistency.
   *  8. (in transaction) Upsert annotation.
   *
   * Throws on any binding or signature failure.
   */
  async markNoteAuthoritativeByReceipt(args: {
    noteIndex: bigint
  }): Promise<void> {
    // --- Validation (outside transaction) ---

    const note = await this.findNoteOrThrow(args.noteIndex)

    const receipt = await this.receipts.getAsync(receiptKey(note.noteHashInner))
    if (!receipt) {
      throw new Error(`Receipt not found for noteHashInner: ${note.noteHashInner}`)
    }

    // Already-annotated guard (idempotent if already receipt-annotated)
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

    if (this.opts.recipientUserId && receipt.recipientUserId !== this.opts.recipientUserId) {
      throw new Error(
        `recipientUserId mismatch: receipt=${receipt.recipientUserId} expected=${this.opts.recipientUserId}`,
      )
    }

    const senderPubKey = pubKeyFromHex(receipt.senderPubKeyHex)
    const sig = ecdsaSigFromHex(receipt.ecdsaSigHex)

    const payload = buildReceiptPayload({
      noteHashInner: Fr.fromString(receipt.noteHashInner),
      amount: BigInt(receipt.amount),
      recipientUserId: Fr.fromString(receipt.recipientUserId),
      senderTpkMHash: Fr.fromString(receipt.senderTpkMHash),
      senderKeyHash: Fr.fromString(receipt.senderKeyHash),
      l1BlockNumber: BigInt(receipt.l1BlockNumber),
    })

    const sigValid = await verifyReceiptSignature(payload, senderPubKey, sig)
    if (!sigValid) {
      throw new Error("ECDSA P256 signature verification failed")
    }

    const hashValid = await verifySenderKeyHashConsistency(
      senderPubKey,
      Fr.fromString(receipt.senderKeyHash),
    )
    if (!hashValid) {
      throw new Error("pubkey ↔ senderKeyHash consistency check failed")
    }

    // --- Write (inside transaction) ---

    const annotation: NoteAnnotation = {
      noteHashInner: note.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.Receipt,
      decidedAtCheckpoint: note.l2BlockNumber,
      noteIndex: note.noteIndex.toString(),
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(annotationKey(note.noteHashInner), annotation)
    })
  }

  /**
   * Mark a note as authoritative deposit (by caller intent).
   * For v0, no L1 event binding is required.
   */
  async markNoteAuthoritativeDeposit(args: { noteIndex: bigint }): Promise<void> {
    const note = await this.findNoteOrThrow(args.noteIndex)

    const annotation: NoteAnnotation = {
      noteHashInner: note.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.Deposit,
      decidedAtCheckpoint: note.l2BlockNumber,
      noteIndex: note.noteIndex.toString(),
    }
    await this.annotations.set(annotationKey(note.noteHashInner), annotation)
  }

  /**
   * Mark a note as a change note (authoritative, self-produced).
   *
   * Requires a `recipientNoteHashInner` linking to a previously recorded `TransactionRecord`.
   * Performs:
   *  1. Hash match: if `record.changeNoteHashInner` is set (precomputed), verify exact match.
   *  2. Amount check: `note.amount === expectedChange`.
   *  3. Input nullification check (best-effort).
   */
  async markNoteChangeNote(args: {
    noteIndex: bigint
    recipientNoteHashInner: string
  }): Promise<void> {
    const record = await this.transactions.getAsync(transactionKey(args.recipientNoteHashInner))
    if (!record) {
      throw new Error(`Transaction record not found: recipientNoteHashInner=${args.recipientNoteHashInner}`)
    }

    const note = await this.findNoteOrThrow(args.noteIndex)

    if (record.changeNoteHashInner && note.noteHashInner !== record.changeNoteHashInner) {
      throw new Error(
        `Change note hash mismatch: expected=${record.changeNoteHashInner} actual=${note.noteHashInner}`,
      )
    }

    const expectedChange = BigInt(record.expectedChange)
    if (note.amount !== expectedChange) {
      throw new Error(
        `Change amount mismatch: expected=${expectedChange} actual=${note.amount}`,
      )
    }

    await this.verifyInputsNullified(record)

    const annotation: NoteAnnotation = {
      noteHashInner: note.noteHashInner,
      authoritativeStatus: AuthoritativeStatus.Authoritative,
      provenanceType: ProvenanceType.ChangeDerived,
      decidedAtCheckpoint: note.l2BlockNumber,
      noteIndex: note.noteIndex.toString(),
    }

    await this.store.transactionAsync(async () => {
      await this.annotations.set(annotationKey(note.noteHashInner), annotation)
      await this.transactions.set(transactionKey(args.recipientNoteHashInner), {
        ...record,
        status: TransferVerificationStatus.Verified,
        verifiedAtBlock: note.l2BlockNumber,
      })
    })
  }

  private async verifyInputsNullified(record: TransactionRecord): Promise<void> {
    if (!this.noteSource.getNoteByHash) return
    for (const inputHash of record.inputNoteHashes) {
      const inputNote = await this.noteSource.getNoteByHash(inputHash, {
        token: this.opts.token!,
        scope: this.opts.scope!,
      })
      if (inputNote && inputNote.status !== NoteLiveness.Nullified) {
        throw new Error(
          `Input note not nullified: hash=${inputHash} status=${inputNote.status}`,
        )
      }
    }
  }

  // -----------------------------------------------------------------------
  // Reconciliation (deferred catch-up on app relaunch)
  // -----------------------------------------------------------------------

  /**
   * Process all `TransactionRecord` entries with `status === "pending"`.
   *
   * Three paths:
   *  1. **Zero-change** (`expectedChange === "0"` and no `changeNoteHashInner`):
   *     verify input notes are nullified, then auto-verify. No annotation written.
   *  2. **Hash-match** (`changeNoteHashInner` is set): find active note with that
   *     exact hash, then run full `markNoteChangeNote` validation.
   *  3. **Legacy fallback** (no `changeNoteHashInner`): amount-matching heuristic
   *     for records created before the shared-randomness refactor.
   *
   * Call on app launch / resume to verify change notes whose transactions
   * mined while the app was closed.
   */
  async reconcilePendingTransfers(): Promise<ReconcileResult> {
    const result: ReconcileResult = { verified: 0, stillPending: 0, failed: 0 }
    const allNotes = await this.fetchNotes()

    const pendingRecords: TransactionRecord[] = []
    for await (const [, record] of this.transactions.entriesAsync()) {
      if (record.status === TransferVerificationStatus.Pending) {
        pendingRecords.push(record)
      }
    }

    const claimed = new Set<string>()

    for (const record of pendingRecords) {
      const expectedChange = BigInt(record.expectedChange)

      // --- Path 1: zero-change (no change note expected) ---
      if (expectedChange === 0n && !record.changeNoteHashInner) {
        try {
          await this.verifyInputsNullified(record)

          const nullifiedInput = allNotes.find(
            (n) =>
              record.inputNoteHashes.includes(n.noteHashInner) &&
              n.status === NoteLiveness.Nullified,
          )

          await this.transactions.set(transactionKey(record.recipientNoteHashInner), {
            ...record,
            status: TransferVerificationStatus.Verified,
            verifiedAtBlock: nullifiedInput?.l2BlockNumber,
          })
          result.verified++
        } catch {
          result.stillPending++
        }
        continue
      }

      // --- Path 2: hash-match (precomputed changeNoteHashInner) ---
      if (record.changeNoteHashInner) {
        const match = allNotes.find(
          (n) =>
            n.status === NoteLiveness.Active &&
            n.noteHashInner === record.changeNoteHashInner &&
            !claimed.has(n.noteHashInner),
        )
        if (!match) {
          result.stillPending++
          continue
        }
        try {
          await this.markNoteChangeNote({
            noteIndex: match.noteIndex,
            recipientNoteHashInner: record.recipientNoteHashInner,
          })
          claimed.add(match.noteHashInner)
          result.verified++
        } catch {
          await this.transactions.set(transactionKey(record.recipientNoteHashInner), {
            ...record,
            status: TransferVerificationStatus.Failed,
          })
          result.failed++
        }
        continue
      }

      // --- Path 3: legacy fallback (amount-matching) ---
      const candidates = []
      for (const note of allNotes) {
        if (note.status !== NoteLiveness.Active) continue
        if (note.amount !== expectedChange) continue
        if (claimed.has(note.noteHashInner)) continue

        const hasReceipt = await this.receipts.getAsync(receiptKey(note.noteHashInner))
        if (hasReceipt) continue

        const existing = await this.annotations.getAsync(annotationKey(note.noteHashInner))
        if (existing) continue

        candidates.push(note)
      }

      if (candidates.length === 0) {
        result.stillPending++
        continue
      }

      let match = candidates[0]!
      if (candidates.length > 1) {
        const betterMatch = candidates.find(() => {
          return allNotes.some(
            (n) =>
              record.inputNoteHashes.includes(n.noteHashInner) &&
              n.status === NoteLiveness.Nullified,
          )
        })
        if (betterMatch) match = betterMatch
      }

      try {
        await this.markNoteChangeNote({
          noteIndex: match.noteIndex,
          recipientNoteHashInner: record.recipientNoteHashInner,
        })
        claimed.add(match.noteHashInner)
        result.verified++
      } catch {
        await this.transactions.set(transactionKey(record.recipientNoteHashInner), {
          ...record,
          status: TransferVerificationStatus.Failed,
        })
        result.failed++
      }
    }

    return result
  }

  // -----------------------------------------------------------------------
  // Reorg handling
  // -----------------------------------------------------------------------

  /**
   * Delete all annotations whose `decidedAtCheckpoint` is strictly above
   * `blockNumber`. Call this synchronously with PXE's `chain-pruned` handler
   * before re-sync begins.
   *
   * Receipts are never deleted — they are signed artifacts independent of
   * chain state.
   */
  async rollbackToBlock(blockNumber: number): Promise<void> {
    await this.store.transactionAsync(async () => {
      for await (const [key, ann] of this.annotations.entriesAsync()) {
        if (ann.decidedAtCheckpoint > blockNumber) {
          await this.annotations.delete(key)
        }
      }

      for await (const [key, record] of this.transactions.entriesAsync()) {
        if (
          record.status === TransferVerificationStatus.Verified &&
          record.verifiedAtBlock !== undefined &&
          record.verifiedAtBlock > blockNumber
        ) {
          await this.transactions.set(key, {
            ...record,
            status: TransferVerificationStatus.Pending,
            verifiedAtBlock: undefined,
          })
        }
      }
    })
  }

  // -----------------------------------------------------------------------
  // Balance computation
  // -----------------------------------------------------------------------

  /**
   * Recompute balances from source-of-truth state.
   *
   * - `uxSpendable`: sum of all **active** notes (PXE view).
   * - `authoritativeSpendable`: sum of **active** notes whose `noteHashInner`
   *   has an annotation with `authoritative` status.
   *
   * Un-annotated notes are implicitly `unknown` and excluded from
   * `authoritativeSpendable`.
   */
  async computeBalances(): Promise<BalanceResult> {
    const allNotes = await this.fetchNotes()

    let uxSpendable = 0n
    let authoritativeSpendable = 0n
    const seenAuth = new Set<string>()

    for (const note of allNotes) {
      if (note.status !== NoteLiveness.Active) continue
      uxSpendable += note.amount

      if (seenAuth.has(note.noteHashInner)) continue
      const annotation = await this.annotations.getAsync(annotationKey(note.noteHashInner))
      if (annotation && annotation.authoritativeStatus === AuthoritativeStatus.Authoritative) {
        authoritativeSpendable += note.amount
        seenAuth.add(note.noteHashInner)
      }
    }

    return { uxSpendable, authoritativeSpendable }
  }
}
