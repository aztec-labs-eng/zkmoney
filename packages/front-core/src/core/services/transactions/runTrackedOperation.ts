import {
  QueueStatus,
  SubmittedPendingRecordPersistError,
  TokenActionEnum,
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

export interface RunTrackedOperationOptions {
  /** Write SUCCESS when `run` returns. Off when a receipt poller owns the terminal write. */
  completeOnReturn?: boolean
  /** Errors that mean the user backed out before anything was sent: the pending row is removed. */
  discardRowIf?: (err: unknown) => boolean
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
      txHash?: string
    }

export const CANCELLED_BEFORE_SUBMIT = "Cancelled by user before submit"

const isAbortError = (err: unknown): boolean =>
  err instanceof Error && (err.name === "AbortError" || err.message === "AbortError")

const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : "Unknown error occurred"

/**
 * Runs one user flow as one operation: mints the ids, opens the abort signal, writes the pending
 * row, runs the flow, stamps the tx hash, and writes the row's terminal state. The flow inside
 * `run` never touches the row's status; whatever it throws lands here, and the row is written
 * exactly once.
 */
export async function runTrackedOperation<T extends { txHash?: string }>(
  row: TrackedRow,
  run: (op: TrackedOperation) => Promise<T>,
  opts: RunTrackedOperationOptions = {},
): Promise<TrackedOutcome<T>> {
  let handle: OperationHandle
  try {
    handle = startOperation(row.kind)
  } catch (err) {
    return { success: false, phase: "setup", error: messageOf(err), cause: err }
  }
  const operationId = handle.operationId
  const lifecycle = TxLifecycleService.getInstance()
  const isWithdraw = row.kind === "withdraw"

  let queueId: string | undefined
  // The latest Mining stamp; drained before the terminal write so it can never land after it.
  let miningStamp: Promise<unknown> = Promise.resolve()
  let onMining: ((e: ProvingProgressEvent) => void) | undefined
  const stopListening = () => {
    if (onMining) provingProgress.off("stage-start", onMining)
    onMining = undefined
  }

  try {
    queueId = await mintQueueId(lifecycle, row)
    await persistRow(lifecycle, row, queueId, operationId)
    if (!isWithdraw) {
      const q = queueId
      onMining = (e) => {
        if (e.stage !== ProvingStage.Mining || e.operationId !== operationId || !e.txHash) return
        miningStamp = TransactionStorage.get()
          .patchSynthRowAtMining(q, QueueStatus.MINING, e.txHash)
          .catch((err) => logger.warn("[runTrackedOperation] Mining stamp failed:", err))
      }
      provingProgress.on("stage-start", onMining)
    }
  } catch (err) {
    stopListening()
    if (queueId !== undefined) {
      // The tracker entry exists even when the row write failed; closing it is best-effort since
      // storage may be down for the same reason.
      if (!isWithdraw) {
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
    }
  }

  const op: TrackedOperation = { queueId, operationId, kind: row.kind }
  try {
    let value: T
    try {
      value = await run(op)
    } catch (err) {
      stopListening()
      await miningStamp
      return await settleFailure(lifecycle, row, op, handle.context, err, opts)
    }
    stopListening()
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

/**
 * Classifies a failed `run` and writes the row once. Submission evidence comes first: a tx the node
 * accepted is never cancelled or removed. Among pre-submit failures the ambient abort wins over
 * `discardRowIf`, whose web implementation matches any error named AbortError.
 */
async function settleFailure<T>(
  lifecycle: TxLifecycleService,
  row: TrackedRow,
  op: TrackedOperation,
  ctx: ProvingOperationContext,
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
  // A burn the node accepted stays open with its hash: the withdrawal tracker reads the chain to
  // tell mined from dropped, and a rescan never rebuilds a hash already on a record.
  const stampWithdrawHash = async (hash: string) => {
    const store = WithdrawalStorage.get()
    await store.patch(queueId, {
      phase: store.get(queueId)?.phase ?? "submitting",
      l2TxHash: hash as WithdrawalRecord["l2TxHash"],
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

  if (submittedTxHash !== undefined) {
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

  const ambientAbort = isAbortError(err) && ctx.abortController.signal.aborted
  const discard = !ambientAbort && opts.discardRowIf?.(err) === true
  const abort = ambientAbort || (!discard && isAbortError(err))

  try {
    if (abort) {
      if (isWithdraw) await WithdrawalStorage.get().remove(queueId)
      else
        await lifecycle.completeTransaction(
          queueId,
          QueueStatus.CANCELLED,
          undefined,
          CANCELLED_BEFORE_SUBMIT,
        )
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
