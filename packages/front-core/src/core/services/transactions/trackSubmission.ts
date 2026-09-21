import {
  provingProgress,
  ProvingStage,
  type ProvingProgressEvent,
} from "@obsidion/proving-progress"
import { TxHash, TxStatus } from "@aztec/stdlib/tx"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import type { Hex } from "viem"
import { isRevertedInclusion, type ReorgTxReceiptLike } from "../chain/receiptTypes"

/** Only node receipt evidence, never a computed hash or a transport error, determines failure. */
export function isFailedSubmission(
  receipt: Pick<ReorgTxReceiptLike, "status" | "executionResult">,
): boolean {
  return receipt.status === TxStatus.DROPPED || isRevertedInclusion(receipt)
}

/**
 * The transaction reached the node but its outcome is still unknown — the wallet lost the thread,
 * not the money. Flows throw this instead of a failure so callers report it as pending: the row is
 * live in the feed and the chain decides it. Reporting a failure here is what invites a second
 * payment.
 */
export class TxInFlightError extends Error {
  constructor(readonly txHash: string, override readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause))
    this.name = "TxInFlightError"
  }
}

export interface SubmissionTracker {
  /** The hash the wallet emitted at the submit boundary; undefined until then. */
  readonly txHash: Hex | undefined
  /**
   * The hash if the transaction may still land, else null. Null means one of two things, and a
   * caller wanting to fail a row may only do so on this: nothing was ever submitted, or a receipt
   * says the transaction is dropped or reverted. An unreachable node keeps the hash — ambiguity
   * resolves in favour of the transaction existing.
   */
  survived(node: Pick<AztecNode, "getTxReceipt">): Promise<Hex | null>
  /** Detach the listener and settle any in-flight `onSubmitted` write. */
  stop(): Promise<void>
}

/**
 * Watches one operation across the submit boundary.
 *
 * The wallet emits `ProvingStage.Mining` carrying the real hash on the line above
 * `aztecNode.sendTx`, so a rejection arriving after it says nothing about whether the transaction
 * reached the node — a throttled timer or a dropped socket rejects an already-submitted send just
 * as readily as a real failure does. Treating that as a failure is how a user is told to pay
 * twice. Only a receipt settles it, which is what {@link SubmissionTracker.survived} asks for.
 *
 * `onSubmitted` runs once, at the boundary, for the caller to stamp the hash onto whichever store
 * owns its row. Its result is awaited but discarded, and a rejection is swallowed: a storage
 * failure must not fail a transaction that is already on chain.
 */
export function trackSubmission(
  operationId: string,
  onSubmitted?: (txHash: Hex) => unknown,
): SubmissionTracker {
  let txHash: Hex | undefined
  let write = Promise.resolve()

  const onMining = (event: ProvingProgressEvent) => {
    if (event.operationId !== operationId || event.stage !== ProvingStage.Mining || !event.txHash)
      return
    if (txHash) return
    txHash = event.txHash as Hex
    const hash = txHash
    write = Promise.resolve(onSubmitted?.(hash)).then(
      () => {},
      () => {},
    )
  }
  provingProgress.on("stage-start", onMining)

  return {
    get txHash() {
      return txHash
    },
    async survived(node) {
      await write
      if (!txHash) return null
      const receipt = await node.getTxReceipt(TxHash.fromString(txHash)).catch(() => undefined)
      if (receipt && isFailedSubmission(receipt)) return null
      return txHash
    },
    async stop() {
      provingProgress.off("stage-start", onMining)
      await write
    },
  }
}
