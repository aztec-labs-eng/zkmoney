import { createLogger } from "@aztec/foundation/log"
import {
  provingProgress,
  type ProvingOperationContext,
  type TxKind,
} from "@obsidion/proving-progress"

const log = createLogger("wallet-sdk:operation")

/** Monotonically increasing counter for `operationId`s — survives hot reload. */
let _operationCounter = 0

/** Mints the id an operation's row, stage events and `sendTx` share. */
export function nextOperationId(kind: TxKind): string {
  return `${kind}_${++_operationCounter}_${Date.now()}`
}

/** `cancelOperation`'s answer: accepted, the tx already left for the node, or nothing to cancel. */
export type CancelOutcome = "aborted" | "too-late" | "none"

/** `pending`: claimed, not opened yet. `ended`: sealed or over. */
export type OperationPhase = "unknown" | "pending" | "running" | "sending" | "ended"

export interface OperationStatus {
  readonly phase: OperationPhase
  /** A cancel was accepted for this operation. */
  readonly cancelled: boolean
}

export interface OperationHandle {
  readonly operationId: string
  readonly kind: TxKind
  readonly context: ProvingOperationContext
  /** Fixes the outcome: from here a cancel never fires the signal. */
  seal(): void
  /** Registers a write `sendTx` awaits once the tx can no longer be cancelled, before sending it. */
  beforeSend(write: (txHash: string) => Promise<void>): void
  /**
   * Clears the registry only while this operation is still the live one, recording a caller-named
   * operation as ended first. Never throws.
   */
  end(): void
}

const ENDED_CAP = 64

/** Ids owned by a running flow. */
const claimed = new Set<string>()
/** Claimed ids cancelled before their operation opened. */
const rememberedCancels = new Set<string>()
/** Caller-named operations that ended, oldest first. */
const endedOperations = new Map<string, { sending: boolean; cancelled: boolean }>()
const sealed = new WeakSet<ProvingOperationContext>()
const beforeSendWrites = new WeakMap<ProvingOperationContext, (txHash: string) => Promise<void>>()
const statusListeners = new Set<() => void>()
const statuses = new Map<string, OperationStatus>()

/**
 * Registers the process-wide operation context that every abort gate and the native prover read.
 * Throws `LocalProvingInFlight` while another operation is live; a registration whose change
 * listener throws is rolled back before the error propagates. A cancel remembered for
 * `operationId` opens it already aborted.
 */
export function startOperation(kind: TxKind, operationId?: string): OperationHandle {
  const context: ProvingOperationContext = {
    abortController: new AbortController(),
    operationId: operationId ?? nextOperationId(kind),
    kind,
    submitStarted: false,
  }
  if (operationId !== undefined && rememberedCancels.has(operationId)) {
    context.abortController.abort()
  }
  try {
    provingProgress.registerOperationContext(context)
  } catch (err) {
    if (provingProgress.getCurrentOperationContext() === context) clearQuietly()
    throw err
  }
  if (operationId !== undefined) {
    rememberedCancels.delete(operationId)
    endedOperations.delete(operationId)
  }
  notifyStatus()
  return {
    operationId: context.operationId,
    kind,
    context,
    seal() {
      if (sealed.has(context)) return
      sealed.add(context)
      notifyStatus()
    },
    beforeSend(write) {
      beforeSendWrites.set(context, write)
    },
    end() {
      if (provingProgress.getCurrentOperationContext() !== context) return
      if (operationId !== undefined) recordEnded(operationId, context)
      clearQuietly()
      notifyStatus()
    },
  }
}

export function currentOperation(): ProvingOperationContext | undefined {
  return provingProgress.getCurrentOperationContext()
}

/** Claims `operationId` for a running flow, so a cancel before it opens is remembered. */
export function claimOperation(operationId: string): void {
  if (claimed.has(operationId)) return
  claimed.add(operationId)
  notifyStatus()
}

/** Ends a flow's ownership of `operationId` and forgets its remembered cancel and ended record. */
export function retireOperation(operationId: string): void {
  const hadClaim = claimed.delete(operationId)
  const hadCancel = rememberedCancels.delete(operationId)
  const hadEnded = endedOperations.delete(operationId)
  if (hadClaim || hadCancel || hadEnded) notifyStatus()
}

/**
 * Fires the signal of the live operation named `operationId`, or remembers the cancel for a
 * claimed id that has not opened. A sending or sealed operation is left alone.
 */
export function cancelOperation(operationId: string): CancelOutcome {
  const ctx = provingProgress.getCurrentOperationContext()
  if (ctx?.operationId === operationId) {
    if (ctx.submitStarted) return "too-late"
    if (sealed.has(ctx)) return "none"
    if (!ctx.abortController.signal.aborted) {
      ctx.abortController.abort()
      notifyStatus()
    }
    return "aborted"
  }
  const ended = endedOperations.get(operationId)
  if (ended) return ended.sending ? "too-late" : "none"
  if (!claimed.has(operationId)) return "none"
  if (!rememberedCancels.has(operationId)) {
    rememberedCancels.add(operationId)
    notifyStatus()
  }
  return "aborted"
}

/** The same object for the same answer, so it can serve as a `useSyncExternalStore` snapshot. */
export function operationStatus(operationId: string): OperationStatus {
  const ctx = provingProgress.getCurrentOperationContext()
  if (ctx?.operationId === operationId) {
    const phase = sealed.has(ctx) ? "ended" : ctx.submitStarted ? "sending" : "running"
    return statusOf(phase, ctx.abortController.signal.aborted)
  }
  const ended = endedOperations.get(operationId)
  if (ended) return statusOf("ended", ended.cancelled)
  if (claimed.has(operationId)) return statusOf("pending", rememberedCancels.has(operationId))
  return statusOf("unknown", false)
}

/** Calls `listener` after any change `operationStatus` can show. Returns the unsubscribe. */
export function subscribeOperationStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

/** Flags the operation as sending: from here a cancel answers "too-late". */
export function markSending(ctx: ProvingOperationContext): void {
  if (ctx.submitStarted) return
  ctx.submitStarted = true
  notifyStatus()
}

/** Runs the write the operation's owner registered with `beforeSend`. A throw means nothing is sent. */
export async function runBeforeSend(ctx: ProvingOperationContext, txHash: string): Promise<void> {
  await beforeSendWrites.get(ctx)?.(txHash)
}

/** Test seam: forgets claims, remembered cancels, ended records and status listeners. */
export function resetOperationsForTests(): void {
  claimed.clear()
  rememberedCancels.clear()
  endedOperations.clear()
  statusListeners.clear()
}

function recordEnded(operationId: string, ctx: ProvingOperationContext): void {
  endedOperations.set(operationId, {
    sending: ctx.submitStarted,
    cancelled: ctx.abortController.signal.aborted,
  })
  if (endedOperations.size > ENDED_CAP) endedOperations.delete(endedOperations.keys().next().value!)
}

function statusOf(phase: OperationPhase, cancelled: boolean): OperationStatus {
  const key = `${phase}:${cancelled}`
  let status = statuses.get(key)
  if (!status) {
    status = Object.freeze({ phase, cancelled })
    statuses.set(key, status)
  }
  return status
}

function notifyStatus(): void {
  for (const listener of [...statusListeners]) {
    try {
      listener()
    } catch (err) {
      log.warn("operation status listener threw", err)
    }
  }
}

function clearQuietly(): void {
  try {
    provingProgress.clearOperationContext()
  } catch (err) {
    log.warn("operation-context-change listener threw during clear", err)
  }
}
