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

/** Answer of `cancelCurrent`: the signal fired, the tx already left for the node, or nothing was running. */
export type CancelOutcome = "aborted" | "too-late" | "none"

export interface OperationHandle {
  readonly operationId: string
  readonly kind: TxKind
  readonly context: ProvingOperationContext
  /** Clears the registry only while this operation is still the live one. Never throws. */
  end(): void
}

/**
 * Registers the process-wide operation context that every abort gate and the native prover read.
 * Throws `LocalProvingInFlight` while another operation is live; a registration whose change
 * listener throws is rolled back before the error propagates.
 */
export function startOperation(kind: TxKind, operationId?: string): OperationHandle {
  const context: ProvingOperationContext = {
    abortController: new AbortController(),
    operationId: operationId ?? nextOperationId(kind),
    kind,
    submitStarted: false,
  }
  try {
    provingProgress.registerOperationContext(context)
  } catch (err) {
    if (provingProgress.getCurrentOperationContext() === context) clearQuietly()
    throw err
  }
  return {
    operationId: context.operationId,
    kind,
    context,
    end() {
      if (provingProgress.getCurrentOperationContext() === context) clearQuietly()
    },
  }
}

export function currentOperation(): ProvingOperationContext | undefined {
  return provingProgress.getCurrentOperationContext()
}

/** Aborts the live operation. Once `node.sendTx` ran nothing reads the signal, so the answer is "too-late". */
export function cancelCurrent(): CancelOutcome {
  const ctx = provingProgress.getCurrentOperationContext()
  if (!ctx) return "none"
  if (ctx.submitStarted) return "too-late"
  ctx.abortController.abort()
  return "aborted"
}

function clearQuietly(): void {
  try {
    provingProgress.clearOperationContext()
  } catch (err) {
    log.warn("operation-context-change listener threw during clear", err)
  }
}
