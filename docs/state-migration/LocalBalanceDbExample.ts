/**
 * LocalBalanceDbExample.ts
 *
 * Example state machine for LOCAL_BALANCE_DB.md.
 * - Incoming transfer credits require note + receipt join.
 * - Unmatched artifacts are hidden from normal UX.
 * - Includes transfer_out, deposit, withdrawal, and change-note events.
 * - Maintains l2FinalBalance and l1FinalBalance.
 */

export type Field = string
export type TxHash = string
export type Bytes = Uint8Array
export type EntryId = string
export type Numberish = number | bigint
export type CheckpointNumber = bigint

export type MatchStatus =
  | "unmatched_note_hidden"
  | "unmatched_receipt_hidden"
  | "matched_pending_checks"
  | "matched_l2_credited"
  | "matched_l1_credited"
  | "rejected"

const toBigInt = (value: Numberish): bigint => (typeof value === "bigint" ? value : BigInt(value))

export interface IncomingTransferNote {
  receiptId: Field
  amount: bigint
  txHash: TxHash
  checkpointNumber?: CheckpointNumber
}

export interface ReceiptLogPlaintext {
  receiptId: Field
  senderUserId: Field
  recipientUserId: Field
  amount: bigint
  senderNonce: Field
  senderPubkeyBytes: Bytes
  senderSigBytes: Bytes
  txHash: TxHash
  checkpointNumber?: CheckpointNumber
}

export interface TransferOutEffect {
  effectId: EntryId
  amount: bigint
  txHash: TxHash
  checkpointNumber?: CheckpointNumber
  receiptId?: Field
}

export interface DepositClaimEffect {
  effectId: EntryId
  amount: bigint
  txHash: TxHash
  checkpointNumber?: CheckpointNumber
}

export interface DepositReceiptFallbackEffect {
  effectId: EntryId
  amount: bigint
  externalRef: string // e.g. l1TxHash:logIndex
}

export interface WithdrawIntentEffect {
  effectId: EntryId
  amount: bigint
  txHash: TxHash
  checkpointNumber?: CheckpointNumber
}

export interface WithdrawFinalizedEffect {
  effectId: EntryId
  externalRef: string
}

export interface ChangeNoteObservedEffect {
  effectId: EntryId
  txHash: TxHash
  checkpointNumber?: CheckpointNumber
}

export interface PortalEnrollmentChecker {
  // `senderUserId` is expected to be a hash/identifier derived from `senderPubkeyBytes`.
  isEnrolled(senderUserId: Field): Promise<boolean>
}

export interface ReceiptSignatureVerifier {
  verifyTransferReceiptSig(input: {
    senderPubkeyBytes: Bytes
    senderSigBytes: Bytes
    senderUserId: Field
    recipientUserId: Field
    amount: bigint
    senderNonce: Field
    receiptId: Field
    domainSeparator: string
  }): Promise<boolean>
}

export interface CheckpointFinalityOracle {
  resolveCheckpoint(txHash: TxHash): Promise<CheckpointNumber | undefined>
  getProvenTip(): Promise<CheckpointNumber>
}

// Alpha adapter shape: checkpoint := blockNumber for now.
export interface AztecNodeTxReader {
  getTxReceipt(txHash: TxHash): Promise<{ blockNumber?: Numberish }>
}
export interface L1RollupTipsReader {
  getTips(): Promise<{ pending: Numberish; proven: Numberish }>
}
export class AztecAlphaCheckpointOracle implements CheckpointFinalityOracle {
  constructor(
    private readonly node: AztecNodeTxReader,
    private readonly rollup: L1RollupTipsReader,
  ) {}
  async resolveCheckpoint(txHash: TxHash): Promise<CheckpointNumber | undefined> {
    const receipt = await this.node.getTxReceipt(txHash)
    return receipt.blockNumber === undefined ? undefined : toBigInt(receipt.blockNumber)
  }
  async getProvenTip(): Promise<CheckpointNumber> {
    return toBigInt((await this.rollup.getTips()).proven)
  }
}

type ReceiptRecord = {
  status: MatchStatus
  note?: IncomingTransferNote
  receipt?: ReceiptLogPlaintext
  signatureOk?: boolean
  enrollmentOk?: boolean
  creditedL2?: boolean
  creditedL1?: boolean
  rejectedReason?: string
  updatedAtMs: number
}

type EffectKind =
  | "deposit_claim"
  | "deposit_receipt_fallback"
  | "transfer_out"
  | "withdraw_intent"
  | "withdraw_finalized"
  | "change_note_observed"
type EffectDirection = "credit" | "debit" | "neutral"
type EffectStatus = "pending" | "applied_l2" | "applied_l1" | "rejected"
type EffectRecord = {
  effectId: EntryId
  kind: EffectKind
  direction: EffectDirection
  amount: bigint
  txHash?: TxHash
  checkpointNumber?: CheckpointNumber
  l1FinalByConstruction?: boolean
  receiptId?: Field
  appliedL2: boolean
  appliedL1: boolean
  status: EffectStatus
  rejectedReason?: string
  updatedAtMs: number
}

export class LocalBalanceDbExample {
  public l2FinalBalance: bigint = 0n
  public l1FinalBalance: bigint = 0n

  private readonly receipts = new Map<Field, ReceiptRecord>()
  private readonly effects = new Map<EntryId, EffectRecord>()

  constructor(
    private readonly recipientUserId: Field,
    private readonly domainSeparator: string,
    private readonly portal: PortalEnrollmentChecker,
    private readonly sigVerifier: ReceiptSignatureVerifier,
    private readonly finality: CheckpointFinalityOracle,
  ) {}

  async ingestIncomingNote(note: IncomingTransferNote): Promise<void> {
    this.upsertReceipt(note.receiptId, (r) => {
      r.note = note
      if (r.status !== "rejected")
        r.status = r.receipt ? "matched_pending_checks" : "unmatched_note_hidden"
    })
    await this.maybeResolveCheckpointForReceipt(note.receiptId)
    await this.tryMatchAndCredit(note.receiptId)
  }

  async ingestReceiptLog(receipt: ReceiptLogPlaintext): Promise<void> {
    if (receipt.recipientUserId !== this.recipientUserId) {
      this.upsertReceipt(receipt.receiptId, (r) => {
        r.receipt = receipt
        r.status = "rejected"
        r.rejectedReason = "receipt recipient_user_id mismatch"
      })
      return
    }
    this.upsertReceipt(receipt.receiptId, (r) => {
      r.receipt = receipt
      if (r.status !== "rejected")
        r.status = r.note ? "matched_pending_checks" : "unmatched_receipt_hidden"
    })
    await this.maybeResolveCheckpointForReceipt(receipt.receiptId)
    await this.tryMatchAndCredit(receipt.receiptId)
  }

  async ingestTransferOut(effect: TransferOutEffect): Promise<void> {
    await this.ingestEffect(
      effect.effectId,
      "transfer_out",
      "debit",
      effect.amount,
      effect.txHash,
      effect.checkpointNumber,
      false,
      effect.receiptId,
    )
  }
  async ingestDepositClaim(effect: DepositClaimEffect): Promise<void> {
    await this.ingestEffect(
      effect.effectId,
      "deposit_claim",
      "credit",
      effect.amount,
      effect.txHash,
      effect.checkpointNumber,
      false,
    )
  }
  async ingestDepositReceiptFallback(effect: DepositReceiptFallbackEffect): Promise<void> {
    await this.ingestEffect(
      effect.effectId,
      "deposit_receipt_fallback",
      "credit",
      effect.amount,
      undefined,
      undefined,
      true,
    )
  }
  async ingestWithdrawIntent(effect: WithdrawIntentEffect): Promise<void> {
    await this.ingestEffect(
      effect.effectId,
      "withdraw_intent",
      "debit",
      effect.amount,
      effect.txHash,
      effect.checkpointNumber,
      false,
    )
  }
  async ingestWithdrawFinalized(effect: WithdrawFinalizedEffect): Promise<void> {
    await this.ingestEffect(
      effect.effectId,
      "withdraw_finalized",
      "neutral",
      0n,
      undefined,
      undefined,
      true,
    )
  }
  async ingestChangeNoteObserved(effect: ChangeNoteObservedEffect): Promise<void> {
    await this.ingestEffect(
      effect.effectId,
      "change_note_observed",
      "neutral",
      0n,
      effect.txHash,
      effect.checkpointNumber,
      false,
    )
  }

  // TODO(reorg): rollback is intentionally deferred.
  async reconcileFinality(): Promise<void> {
    for (const id of this.receipts.keys()) {
      await this.maybeResolveCheckpointForReceipt(id)
      await this.tryPromoteIncomingToL1(id)
    }
    for (const id of this.effects.keys()) {
      await this.maybeResolveCheckpointForEffect(id)
      await this.tryApplyEffectL1(id)
    }
  }

  computeL1FinalBalanceAsOf(snapshotS: CheckpointNumber): bigint {
    let out = 0n
    for (const rec of this.receipts.values()) {
      if (!rec.note || !rec.receipt || rec.status === "rejected") continue
      if (rec.signatureOk !== true || rec.enrollmentOk !== true) continue
      const cp = rec.receipt.checkpointNumber ?? rec.note.checkpointNumber
      if (cp !== undefined && cp <= snapshotS) out += rec.receipt.amount
    }
    for (const effect of this.effects.values()) {
      if (effect.status === "rejected") continue
      const delta = this.getEffectDelta(effect)
      if (delta === 0n) continue
      if (effect.l1FinalByConstruction) out += delta
      else if (effect.checkpointNumber !== undefined && effect.checkpointNumber <= snapshotS)
        out += delta
    }
    return out
  }

  listVisibleIncomingReceiptIds(): Field[] {
    const out: Field[] = []
    for (const [id, rec] of this.receipts.entries()) {
      if (rec.status === "matched_l2_credited" || rec.status === "matched_l1_credited") out.push(id)
    }
    return out
  }
  listHiddenUnmatchedReceiptIds(): Field[] {
    const out: Field[] = []
    for (const [id, rec] of this.receipts.entries()) {
      if (rec.status === "unmatched_note_hidden" || rec.status === "unmatched_receipt_hidden")
        out.push(id)
    }
    return out
  }
  pruneHiddenUnmatched(maxAgeMs: number): number {
    const now = Date.now()
    let deleted = 0
    for (const [id, rec] of this.receipts.entries()) {
      const hidden =
        rec.status === "unmatched_note_hidden" || rec.status === "unmatched_receipt_hidden"
      if (hidden && now - rec.updatedAtMs > maxAgeMs) {
        this.receipts.delete(id)
        deleted++
      }
    }
    return deleted
  }

  getReceiptRecord(receiptId: Field): Readonly<ReceiptRecord> | undefined {
    return this.receipts.get(receiptId)
  }
  getEffectRecord(effectId: EntryId): Readonly<EffectRecord> | undefined {
    return this.effects.get(effectId)
  }
  listEffectIdsByKind(kind: EffectKind): EntryId[] {
    const out: EntryId[] = []
    for (const [id, rec] of this.effects.entries()) if (rec.kind === kind) out.push(id)
    return out
  }

  private async tryMatchAndCredit(receiptId: Field): Promise<void> {
    const rec = this.receipts.get(receiptId)
    if (!rec || !rec.note || !rec.receipt || rec.status === "rejected") return
    if (rec.note.amount !== rec.receipt.amount || rec.note.receiptId !== rec.receipt.receiptId) {
      return this.rejectReceipt(receiptId, "note/receipt mismatch (amount or receipt_id)")
    }
    if (rec.signatureOk === undefined) {
      rec.signatureOk = await this.sigVerifier.verifyTransferReceiptSig({
        senderPubkeyBytes: rec.receipt.senderPubkeyBytes,
        senderSigBytes: rec.receipt.senderSigBytes,
        senderUserId: rec.receipt.senderUserId,
        recipientUserId: rec.receipt.recipientUserId,
        amount: rec.receipt.amount,
        senderNonce: rec.receipt.senderNonce,
        receiptId: rec.receipt.receiptId,
        domainSeparator: this.domainSeparator,
      })
      if (!rec.signatureOk) return this.rejectReceipt(receiptId, "invalid sender signature")
    }
    if (rec.enrollmentOk === undefined) {
      rec.enrollmentOk = await this.portal.isEnrolled(rec.receipt.senderUserId)
      if (!rec.enrollmentOk) return this.rejectReceipt(receiptId, "sender pubkey not enrolled")
    }
    if (!rec.creditedL2) {
      if (!this.applyBalanceDelta("l2", rec.receipt.amount))
        return this.rejectReceipt(receiptId, "l2 balance underflow/overflow guard")
      rec.creditedL2 = true
      rec.status = "matched_l2_credited"
      rec.updatedAtMs = Date.now()
    }
    await this.tryPromoteIncomingToL1(receiptId)
  }

  private async tryPromoteIncomingToL1(receiptId: Field): Promise<void> {
    const rec = this.receipts.get(receiptId)
    if (
      !rec ||
      !rec.note ||
      !rec.receipt ||
      rec.status === "rejected" ||
      !rec.creditedL2 ||
      rec.creditedL1
    )
      return
    const cp = rec.receipt.checkpointNumber ?? rec.note.checkpointNumber
    if (cp === undefined || cp > (await this.finality.getProvenTip())) return
    if (!this.applyBalanceDelta("l1", rec.receipt.amount))
      return this.rejectReceipt(receiptId, "l1 balance underflow/overflow guard")
    rec.creditedL1 = true
    rec.status = "matched_l1_credited"
    rec.updatedAtMs = Date.now()
  }

  private async maybeResolveCheckpointForReceipt(receiptId: Field): Promise<void> {
    const rec = this.receipts.get(receiptId)
    if (!rec) return
    if (rec.note && rec.note.checkpointNumber === undefined)
      rec.note.checkpointNumber = await this.finality.resolveCheckpoint(rec.note.txHash)
    if (rec.receipt && rec.receipt.checkpointNumber === undefined)
      rec.receipt.checkpointNumber = await this.finality.resolveCheckpoint(rec.receipt.txHash)
  }

  private async ingestEffect(
    effectId: EntryId,
    kind: EffectKind,
    direction: EffectDirection,
    amount: bigint,
    txHash?: TxHash,
    checkpointNumber?: CheckpointNumber,
    l1FinalByConstruction?: boolean,
    receiptId?: Field,
  ): Promise<void> {
    if (amount < 0n) throw new Error("amount must be non-negative")
    if (this.effects.has(effectId)) return
    const rec: EffectRecord = {
      effectId,
      kind,
      direction,
      amount,
      txHash,
      checkpointNumber,
      l1FinalByConstruction,
      receiptId,
      appliedL2: false,
      appliedL1: false,
      status: "pending",
      updatedAtMs: Date.now(),
    }
    this.effects.set(effectId, rec)

    await this.maybeResolveCheckpointForEffect(effectId)
    const delta = this.getEffectDelta(rec)
    if (!rec.appliedL2) {
      if (!this.applyBalanceDelta("l2", delta))
        return this.rejectEffect(effectId, "l2 balance underflow/overflow guard")
      rec.appliedL2 = true
      rec.status = "applied_l2"
      rec.updatedAtMs = Date.now()
    }
    if (rec.l1FinalByConstruction) {
      if (!rec.appliedL1) {
        if (!this.applyBalanceDelta("l1", delta))
          return this.rejectEffect(effectId, "l1 balance underflow/overflow guard")
        rec.appliedL1 = true
        rec.status = "applied_l1"
        rec.updatedAtMs = Date.now()
      }
      return
    }
    await this.tryApplyEffectL1(effectId)
  }

  private async maybeResolveCheckpointForEffect(effectId: EntryId): Promise<void> {
    const rec = this.effects.get(effectId)
    if (!rec || rec.status === "rejected" || rec.checkpointNumber !== undefined || !rec.txHash)
      return
    rec.checkpointNumber = await this.finality.resolveCheckpoint(rec.txHash)
    rec.updatedAtMs = Date.now()
  }

  private async tryApplyEffectL1(effectId: EntryId): Promise<void> {
    const rec = this.effects.get(effectId)
    if (
      !rec ||
      rec.status === "rejected" ||
      !rec.appliedL2 ||
      rec.appliedL1 ||
      rec.l1FinalByConstruction
    )
      return
    if (
      rec.checkpointNumber === undefined ||
      rec.checkpointNumber > (await this.finality.getProvenTip())
    )
      return
    if (!this.applyBalanceDelta("l1", this.getEffectDelta(rec)))
      return this.rejectEffect(effectId, "l1 balance underflow/overflow guard")
    rec.appliedL1 = true
    rec.status = "applied_l1"
    rec.updatedAtMs = Date.now()
  }

  private getEffectDelta(rec: EffectRecord): bigint {
    if (rec.direction === "credit") return rec.amount
    if (rec.direction === "debit") return -rec.amount
    return 0n
  }

  private applyBalanceDelta(balance: "l2" | "l1", delta: bigint): boolean {
    if (delta === 0n) return true
    const curr = balance === "l2" ? this.l2FinalBalance : this.l1FinalBalance
    const next = curr + delta
    if (next < 0n) return false
    if (balance === "l2") this.l2FinalBalance = next
    else this.l1FinalBalance = next
    return true
  }

  private upsertReceipt(receiptId: Field, mutate: (r: ReceiptRecord) => void): void {
    const rec: ReceiptRecord =
      this.receipts.get(receiptId) ??
      ({
        status: "unmatched_note_hidden",
        updatedAtMs: Date.now(),
      } as ReceiptRecord)
    mutate(rec)
    rec.updatedAtMs = Date.now()
    this.receipts.set(receiptId, rec)
  }

  private rejectReceipt(receiptId: Field, reason: string): void {
    this.upsertReceipt(receiptId, (r) => {
      r.status = "rejected"
      r.rejectedReason = reason
    })
  }

  private rejectEffect(effectId: EntryId, reason: string): void {
    const rec = this.effects.get(effectId)
    if (!rec) return
    rec.status = "rejected"
    rec.rejectedReason = reason
    rec.updatedAtMs = Date.now()
  }
}
