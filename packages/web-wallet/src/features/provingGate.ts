/**
 * Priority gate between user-initiated transactions and background proving (the SIPA pool
 * refill). Local proving is hard single-flight — a second `sendTx` while one proves throws
 * `LocalProvingInFlight` — and the PXE job queue is FIFO with no priority, so a background proof
 * in the wrong place makes a user's tx FAIL, not just run slow. Mid-proof abort is not possible
 * in the browser (the abort signal is only read at phase boundaries, and bb.js has no
 * cancellation API), so priority means two things: background work never starts while a user
 * flow is active, and a user flow waits out a background proof already past the point of no
 * return instead of colliding with it.
 *
 * Correctness leans on JS single-threading: `runUserFlow` raises the flag synchronously before
 * its first await, and a background prover checks `userFlowActive()` in the same synchronous
 * block that calls `trackBackgroundProve` — no interleaving can slip between the two.
 */
import { useSyncExternalStore } from "react"
import { TxHash } from "@aztec/stdlib/tx"
import type { AztecNode } from "@aztec/aztec.js/node"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
  runTrackedOperation,
  type TrackedOperation,
  type TrackedOutcome,
  type TrackedRow,
} from "@obsidion/front-core"
import { claimOperation, makeAbortError, operationStatus, retireOperation } from "@obsidion/sdk"
import { createExternalState } from "../lib/externalState"
import { withTimeout } from "../lib/withTimeout"

/** A stalled receipt read settles as unconfirmed instead of holding the flow open. */
const RECEIPT_READ_TIMEOUT_MS = 20_000

const userFlows = createExternalState(0)
let backgroundProve: Promise<void> = Promise.resolve()

/** True while any user-initiated tx flow is running — background provers must not start. */
export function userFlowActive(): boolean {
  return userFlows.get() > 0
}

/** React view of `userFlowActive`: disable tx CTAs while a flow runs instead of letting `sendTx` throw. */
export function useUserFlowActive(): boolean {
  return useSyncExternalStore(userFlows.subscribe, userFlowActive)
}

/**
 * Run a user-initiated tx flow: raise the flag, wait out any in-flight background proof. With an
 * operation id the flow owns that id until it settles, so a cancel for it is honoured even before
 * its runner opens, and a rejection after an accepted cancel reads as a cancel.
 */
export async function runUserFlow<T>(
  flow: () => Promise<T>,
  opts: { operationId?: string } = {},
): Promise<T> {
  const { operationId } = opts
  if (operationId !== undefined) claimOperation(operationId)
  userFlows.set(userFlows.get() + 1)
  try {
    await backgroundProve
    if (operationId !== undefined && operationStatus(operationId).cancelled) throw makeAbortError()
    return await flow()
  } catch (err) {
    // Once a runner opened, its outcome decides; before that, an accepted cancel does.
    if (operationId !== undefined && !(err instanceof SubmittedTxError)) {
      const status = operationStatus(operationId)
      if (status.phase === "pending" && status.cancelled) throw makeAbortError()
    }
    throw err
  } finally {
    userFlows.set(userFlows.get() - 1)
    if (operationId !== undefined) retireOperation(operationId)
  }
}

/**
 * Register a background proof as it starts so user flows can wait it out. The failure still
 * belongs to the caller — a failed background proof must never fail a user flow.
 */
export function trackBackgroundProve(start: () => Promise<void>): Promise<void> {
  const run = start()
  backgroundProve = run.catch(() => {})
  return run
}

/** The flow ended as a cancel: the sdk abort error, or a passkey prompt the user closed. */
export function isFlowCancelled(err: unknown): boolean {
  return isPasskeyCancelled(err)
}

/** The tx may already be on its way to the network, so the flow must not offer a retry. */
export class SubmittedTxError extends Error {
  override readonly name = "SubmittedTxError"
  constructor(readonly txHash: string, override readonly cause: unknown) {
    super("This transaction may have been sent, but it couldn't be confirmed.")
  }
}

/** What a screen still on show tells the user about a `SubmittedTxError`. */
export const UNCONFIRMED_NOTICE = {
  title: "Not confirmed",
  message: "We couldn't confirm whether this went through. Check Activity before sending again.",
}

export interface TrackedFlowOptions {
  /** The id the screen minted, so its cancel controls reach this flow. */
  operationId?: string
  /** Reads the receipt of a tx that may have been sent. */
  node: Pick<AztecNode, "getTxReceipt">
}

/**
 * One tx flow's activity row, the web way: no lifecycle poller runs here, so the row completes when
 * `run` returns, and a flow the user backed out of leaves no row. Without an operation id, throws the
 * failed outcome's cause. With one, the outcome decides what is thrown: a cancel as the sdk abort
 * error, a tx that may have been sent as `SubmittedTxError`, anything else as an error that never
 * looks like a cancel.
 */
export async function runTrackedFlow<T extends { txHash?: string }>(
  row: TrackedRow,
  run: (op: TrackedOperation) => Promise<T>,
  opts?: TrackedFlowOptions,
): Promise<T> {
  if (opts?.operationId === undefined) {
    const outcome = await runTrackedOperation(row, run, {
      completeOnReturn: true,
      discardRowIf: isFlowCancelled,
    })
    if (!outcome.success) throw outcome.cause
    return outcome.value
  }
  const { node } = opts
  const outcome = await runTrackedOperation(row, run, {
    completeOnReturn: true,
    discardRowIf: isFlowCancelled,
    operationId: opts.operationId,
    settlement: {
      readReceipt: (txHash) =>
        withTimeout(node.getTxReceipt(TxHash.fromString(txHash)), RECEIPT_READ_TIMEOUT_MS),
    },
  })
  if (outcome.success) return outcome.value
  throw flowError(outcome)
}

function flowError(outcome: Extract<TrackedOutcome<unknown>, { success: false }>): unknown {
  if (outcome.aborted) return makeAbortError()
  if (
    outcome.phase === "run" &&
    outcome.txHash !== undefined &&
    (outcome.unconfirmed || outcome.submittedTrackingFailed)
  ) {
    return new SubmittedTxError(outcome.txHash, outcome.cause)
  }
  if (!isPasskeyCancelled(outcome.cause)) return outcome.cause
  return new Error(outcome.error, { cause: outcome.cause })
}
