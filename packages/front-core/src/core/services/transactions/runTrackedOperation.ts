import {
  QueueStatus,
  SubmittedPendingRecordPersistError,
  TokenActionEnum,
  makeAbortError,
  startOperation,
  type OperationHandle,
} from "@obsidion/sdk"
import {
  provingProgress,
  ProvingStage,
  type OriginalFlowKind,
  type ProvingOperationContext,
  type ProvingProgressEvent,
} from "@obsidion/proving-progress"
import type { TokenInTxService } from "../../../types"
import { TransactionStorage } from "../../storages/TransactionStorage"
import { WithdrawalStorage, newWithdrawalLocalId } from "../bridge/WithdrawalStorage"
import type { WithdrawalRecord } from "../bridge/types"
import { isRevertedInclusion, type ReorgTxReceiptLike } from "../chain/receiptTypes"
import { TxLifecycleService } from "./TxLifecycleService"
import { logger } from "src/utils/logger"

type PaylinkRowParams = Parameters<TxLifecycleService["recordPreSubmitPaylinkRow"]>[2]

/** The activity row an operation owns; the kind picks the store. */
export type TrackedRow =
  | { kind: "send"; token: TokenInTxService; recipient: string; memo?: string }
  | {
      kind: "paylink-create" | "paylink-claim" | "paylink-refund"
      row: Omit<PaylinkRowParams, "kind">
    }
  | { kind: "withdraw"; record: Omit<WithdrawalRecord, "localId" | "operationId"> }

export interface TrackedOperation {
  queueId: string
  operationId: string
  kind: OriginalFlowKind
}

export interface TrackedSettlement {
  /** Reads the receipt of a tx that may have been sent. */
  readReceipt: (txHash: string) => Promise<Pick<ReorgTxReceiptLike, "status" | "executionResult">>
}

export interface RunTrackedOperationOptions {
  /** Write SUCCESS when `run` returns. Off when a receipt poller owns the terminal write. */
  completeOnReturn?: boolean
  /** Errors that mean the user backed out before anything was sent: the pending row is removed. */
  discardRowIf?: (err: unknown) => boolean
  /** Names the operation so a cancel for this id reaches it. Minted when absent. */
  operationId?: string
  /**
   * Settles a cancel by whether the user signed, and a failure that may have been sent by its
   * receipt.
   */
  settlement?: TrackedSettlement
}

export type TrackedOutcome<T> =
  | {
      success: true
      queueId: string
      operationId: string
      txHash?: string
      value: T
      /** The flow finished but its row could not be closed; the flow's result still stands. */
      trackingError?: unknown
    }
  | {
      success: false
      phase: "setup"
      queueId?: string
      operationId?: string
      error: string
      cause: unknown
      /** A cancel stopped the operation before `run`; no row is left. */
      aborted: boolean
    }
  | {
      success: false
      phase: "run"
      queueId: string
      operationId: string
      error: string
      cause: unknown
      aborted: boolean
      /** The tx reached the node but its row is not in its final state; the caller must not retry. */
      submittedTrackingFailed: boolean
      /** The tx may have been sent and could not be confirmed; the caller must not retry. */
      unconfirmed: boolean
      txHash?: string
    }

export const CANCELLED_BEFORE_SUBMIT = "Cancelled by user before submit"

/** Stored error of a failed row whose tx may have been sent but could not be confirmed. */
export const SUBMITTED_UNCONFIRMED_ERROR =
  "This transaction may have been sent, but it couldn't be confirmed."

const isAbortError = (err: unknown): boolean =>
  err instanceof Error && (err.name === "AbortError" || err.message === "AbortError")

const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : "Unknown error occurred"

/**
 * Runs one user flow as one operation: mints the ids, opens the abort signal, writes the pending
 * row, runs the flow, stamps the tx hash, and writes the row's terminal state. The flow inside
 * `run` never touches the row's status; whatever it throws lands here, and the row is written
 * exactly once, after the operation is sealed.
 */
export async function runTrackedOperation<T extends { txHash?: string }>(
  row: TrackedRow,
  run: (op: TrackedOperation) => Promise<T>,
  opts: RunTrackedOperationOptions = {},
): Promise<TrackedOutcome<T>> {
  let handle: OperationHandle
  try {
    handle = startOperation(row.kind, opts.operationId)
  } catch (err) {
    return { success: false, phase: "setup", error: messageOf(err), cause: err, aborted: false }
  }
  const operationId = handle.operationId
  const ctx = handle.context
  // Cancelled before it opened: nothing is written and `run` never starts.
  if (ctx.abortController.signal.aborted) {
    handle.end()
    const cause = makeAbortError()
    return {
      success: false,
      phase: "setup",
      operationId,
      error: cause.message,
      cause,
      aborted: true,
    }
  }
  const lifecycle = TxLifecycleService.getInstance()
  const isWithdraw = row.kind === "withdraw"

  let queueId: string | undefined
  // The latest Mining stamp; drained before the terminal write so it can never land after it.
  let miningStamp: Promise<unknown> = Promise.resolve()
  let miningHash: string | undefined
  let signed = false
  let onMining: ((e: ProvingProgressEvent) => void) | undefined
  let onSigningEnd: ((e: { failed?: boolean }) => void) | undefined
  const stopListening = () => {
    if (onMining) provingProgress.off("stage-start", onMining)
    if (onSigningEnd) provingProgress.off("signing-end", onSigningEnd)
    onMining = undefined
    onSigningEnd = undefined
  }
  // From here a cancel never fires the signal, so what is read here is what gets written.
  const seal = (): SealedRun => {
    handle.seal()
    const sealed = { cancelled: ctx.abortController.signal.aborted, signed, miningHash }
    stopListening()
    return sealed
  }

  try {
    queueId = await mintQueueId(lifecycle, row)
    await persistRow(lifecycle, row, queueId, operationId)
    const q = queueId
    // Recorded before the tx leaves, so a terminal write that never lands still leaves it unretryable.
    if (opts.settlement && !isWithdraw) handle.beforeSend((txHash) => stampSendingRow(q, txHash))
    onMining = (e) => {
      if (e.stage !== ProvingStage.Mining || e.operationId !== operationId || !e.txHash) return
      miningHash = e.txHash
      if (isWithdraw) return
      miningStamp = TransactionStorage.get()
        .patchSynthRowAtMining(q, QueueStatus.MINING, e.txHash)
        .catch((err) => logger.warn("[runTrackedOperation] Mining stamp failed:", err))
    }
    provingProgress.on("stage-start", onMining)
    if (opts.settlement) {
      onSigningEnd = (e) => {
        if (!e.failed) signed = true
      }
      provingProgress.on("signing-end", onSigningEnd)
    }
  } catch (err) {
    const { cancelled } = seal()
    const aborted = opts.settlement !== undefined && cancelled
    if (queueId !== undefined) {
      // The tracker entry exists even when the row write failed; closing it is best-effort since
      // storage may be down for the same reason.
      if (aborted) {
        await removeSeed(lifecycle, isWithdraw, queueId).catch((cleanupErr) =>
          logger.warn("[runTrackedOperation] setup cleanup failed:", cleanupErr),
        )
      } else if (!isWithdraw) {
        await lifecycle
          .completeTransaction(queueId, QueueStatus.FAILED, undefined, messageOf(err))
          .catch((cleanupErr) =>
            logger.warn("[runTrackedOperation] setup cleanup failed:", cleanupErr),
          )
      }
      lifecycle.releaseTracking(queueId)
    }
    handle.end()
    return {
      success: false,
      phase: "setup",
      queueId,
      operationId,
      error: messageOf(err),
      cause: err,
      aborted,
    }
  }

  const op: TrackedOperation = { queueId, operationId, kind: row.kind }
  try {
    let value: T
    try {
      value = await run(op)
    } catch (err) {
      const sealed = seal()
      await miningStamp
      return await settleFailure(lifecycle, row, op, ctx, sealed, err, opts)
    }
    seal()
    await miningStamp
    const txHash = value.txHash ?? handle.context.submittedTxHash
    if (txHash === undefined && opts.completeOnReturn) {
      logger.warn("[runTrackedOperation] flow returned without a tx hash; row left open:", queueId)
    }
    try {
      if (!isWithdraw && txHash !== undefined) {
        if (opts.completeOnReturn) {
          await lifecycle.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
        } else {
          await lifecycle.patchTxHashForQueue(queueId, txHash)
        }
      }
    } catch (err) {
      if (opts.completeOnReturn) {
        // The tx landed and the flow has its result. Reporting it as failed invites a retry that
        // sends it twice, so a row that will not close is logged and the success stands.
        logger.warn("[runTrackedOperation] row not closed after the flow finished:", err)
        return { success: true, queueId, operationId, txHash, value, trackingError: err }
      }
      return {
        success: false,
        phase: "run",
        ...op,
        error: messageOf(err),
        cause: err,
        aborted: false,
        submittedTrackingFailed: true,
        unconfirmed: false,
        txHash,
      }
    }
    return { success: true, queueId, operationId, txHash, value }
  } finally {
    stopListening()
    lifecycle.releaseTracking(queueId)
    handle.end()
  }
}

function mintQueueId(lifecycle: TxLifecycleService, row: TrackedRow): Promise<string> {
  switch (row.kind) {
    case "send":
      return lifecycle.startTrackingTx(TokenActionEnum.SEND)
    case "withdraw":
      return Promise.resolve(newWithdrawalLocalId())
    case "paylink-create":
    case "paylink-claim":
    case "paylink-refund":
      return lifecycle.startTrackingTx(row.row.action)
  }
}

async function persistRow(
  lifecycle: TxLifecycleService,
  row: TrackedRow,
  queueId: string,
  operationId: string,
): Promise<void> {
  switch (row.kind) {
    case "send":
      await lifecycle.recordPreSubmitSendRow(queueId, operationId, {
        token: row.token,
        recipient: row.recipient,
        memo: row.memo,
      })
      return
    case "withdraw":
      await WithdrawalStorage.get().create({ ...row.record, localId: queueId, operationId })
      return
    case "paylink-create":
    case "paylink-claim":
    case "paylink-refund":
      await lifecycle.recordPreSubmitPaylinkRow(queueId, operationId, {
        ...row.row,
        kind: row.kind,
      })
  }
}

/** Stamps the hash a receipt-settled send leaves under, flagged unconfirmed until the row closes. */
async function stampSendingRow(queueId: string, txHash: string): Promise<void> {
  await TransactionStorage.get().updateTransaction(
    (tx) => tx.queueId === queueId,
    (tx) => {
      if (!tx.txHash) tx.txHash = txHash
      tx.unconfirmedUntilClosed = true
    },
  )
}

/** Removes the row a cancelled setup wrote, closing its tracker entry. */
async function removeSeed(
  lifecycle: TxLifecycleService,
  isWithdraw: boolean,
  queueId: string,
): Promise<void> {
  if (isWithdraw) return WithdrawalStorage.get().remove(queueId)
  try {
    await TransactionStorage.get().removeTransaction((tx) => tx.queueId === queueId)
  } finally {
    await lifecycle.completeTransaction(queueId, QueueStatus.CANCELLED)
  }
}

/** What the runner read when it sealed the operation. */
interface SealedRun {
  cancelled: boolean
  /** A passkey signature finished inside the operation; tracked only with `settlement`. */
  signed: boolean
  miningHash?: string
}

/** Only a reverted inclusion proves a sent tx failed; an unreadable receipt proves nothing. */
async function showsRevertedInclusion(
  settlement: TrackedSettlement,
  txHash: string,
): Promise<boolean> {
  try {
    return isRevertedInclusion(await settlement.readReceipt(txHash))
  } catch (err) {
    logger.warn("[runTrackedOperation] receipt read failed:", err)
    return false
  }
}

/**
 * Classifies a failed `run` and writes the row once. Order: send evidence, since a tx that may have
 * been sent is never cancelled or removed; then the cancel read at seal; then `discardRowIf`, whose
 * web implementation matches any error named AbortError; then FAILED.
 */
async function settleFailure<T>(
  lifecycle: TxLifecycleService,
  row: TrackedRow,
  op: TrackedOperation,
  ctx: ProvingOperationContext,
  sealed: SealedRun,
  err: unknown,
  opts: RunTrackedOperationOptions,
): Promise<TrackedOutcome<T>> {
  const { queueId } = op
  const isWithdraw = row.kind === "withdraw"
  const failure = (
    fields: Partial<Extract<TrackedOutcome<T>, { phase: "run" }>>,
  ): TrackedOutcome<T> => ({
    success: false,
    phase: "run",
    ...op,
    error: messageOf(err),
    cause: err,
    aborted: false,
    submittedTrackingFailed: false,
    unconfirmed: false,
    ...fields,
  })
  // The row is left as it was, so the write error is the outcome; a submitted tx stays non-retryable.
  const reportWriteFailure = (
    writeErr: unknown,
    fields: Partial<Extract<TrackedOutcome<T>, { phase: "run" }>>,
  ): TrackedOutcome<T> => {
    logger.warn("[runTrackedOperation] terminal write failed:", writeErr)
    return failure({
      ...fields,
      error: messageOf(writeErr),
      cause: writeErr,
      submittedTrackingFailed: fields.txHash !== undefined,
    })
  }
  // A burn that may have been sent stays open with its hash: the withdrawal tracker reads the chain
  // to tell mined from dropped, and a rescan never rebuilds a hash already on a record.
  const stampWithdrawHash = async (
    hash: string,
    marker: Pick<WithdrawalRecord, "dispatchUnconfirmed"> = {},
  ) => {
    const store = WithdrawalStorage.get()
    await store.patch(queueId, {
      phase: store.get(queueId)?.phase ?? "submitting",
      l2TxHash: hash as WithdrawalRecord["l2TxHash"],
      ...marker,
    })
  }

  const submittedTxHash =
    err instanceof SubmittedPendingRecordPersistError ? err.txHash : ctx.submittedTxHash

  if (err instanceof SubmittedPendingRecordPersistError) {
    const fields = { txHash: err.txHash, submittedTrackingFailed: true } as const
    try {
      if (isWithdraw) await stampWithdrawHash(err.txHash)
      else await lifecycle.patchTxHashForQueue(queueId, err.txHash)
      return failure({ ...fields, error: `Submitted; tracking failed: ${err.cause.message}` })
    } catch (writeErr) {
      return reportWriteFailure(writeErr, fields)
    }
  }

  if (opts.settlement) {
    // A dispatch error never proves the tx was not sent: the node client retries dispatch.
    const sentHash = submittedTxHash ?? (ctx.submitStarted ? sealed.miningHash : undefined)
    if (sentHash !== undefined && isWithdraw) {
      const fields = { txHash: sentHash, submittedTrackingFailed: true }
      try {
        await stampWithdrawHash(sentHash, { dispatchUnconfirmed: true })
        return failure(fields)
      } catch (writeErr) {
        return reportWriteFailure(writeErr, fields)
      }
    }
    if (sentHash !== undefined) {
      const reverted = await showsRevertedInclusion(opts.settlement, sentHash)
      const fields = { txHash: sentHash, unconfirmed: !reverted }
      try {
        await lifecycle.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          sentHash,
          reverted ? messageOf(err) : SUBMITTED_UNCONFIRMED_ERROR,
        )
        return failure(fields)
      } catch (writeErr) {
        return reportWriteFailure(writeErr, fields)
      }
    }
  } else if (submittedTxHash !== undefined) {
    const fields = {
      txHash: submittedTxHash,
      submittedTrackingFailed: isWithdraw || !opts.completeOnReturn,
    }
    try {
      if (isWithdraw) {
        await stampWithdrawHash(submittedTxHash)
      } else if (opts.completeOnReturn) {
        await lifecycle.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          submittedTxHash,
          messageOf(err),
        )
      } else {
        await lifecycle.patchTxHashForQueue(queueId, submittedTxHash)
      }
      return failure(fields)
    } catch (writeErr) {
      return reportWriteFailure(writeErr, fields)
    }
  }

  // With settlement nothing could have been sent here, so a fired signal settles by signing alone:
  // signed keeps a cancelled row, unsigned removes it.
  const settledCancel = opts.settlement !== undefined && sealed.cancelled
  const ambientAbort = isAbortError(err) && sealed.cancelled
  const discard = settledCancel
    ? !sealed.signed
    : !ambientAbort && opts.discardRowIf?.(err) === true
  const abort = settledCancel ? sealed.signed : ambientAbort || (!discard && isAbortError(err))

  try {
    if (abort) {
      if (!isWithdraw) {
        await lifecycle.completeTransaction(
          queueId,
          QueueStatus.CANCELLED,
          undefined,
          CANCELLED_BEFORE_SUBMIT,
        )
      } else if (settledCancel) {
        await WithdrawalStorage.get().cancelByLocalId(queueId, "before-submit")
      } else {
        await WithdrawalStorage.get().remove(queueId)
      }
      return failure({ aborted: true, error: "AbortError" })
    }
    if (discard) {
      const removed = isWithdraw
        ? await WithdrawalStorage.get()
            .remove(queueId)
            .then(() => true)
        : await TransactionStorage.get().removeTransaction(
            (tx) => tx.queueId === queueId && !tx.txHash,
          )
      if (removed) {
        if (!isWithdraw) await lifecycle.completeTransaction(queueId, QueueStatus.CANCELLED)
        return failure({ aborted: true })
      }
    }
    if (isWithdraw) {
      await WithdrawalStorage.get().patch(queueId, { phase: "failed", error: messageOf(err) })
    } else {
      await lifecycle.completeTransaction(queueId, QueueStatus.FAILED, undefined, messageOf(err))
    }
    return failure({})
  } catch (writeErr) {
    return reportWriteFailure(writeErr, {})
  }
}
