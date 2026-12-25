import { bestEffort, diagnosticText } from "@obsidion/core/errors"
import { ProvingStage } from "@obsidion/core/types"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { TxRejectedError } from "@obsidion/sdk"
import type { Hex } from "viem"
import { isRevertedInclusion, type ReorgTxReceiptLike } from "../chain/receiptTypes"
import type { ProvingProgress } from "../../../engine/runtime/prover"
import type { ReadonlyStore } from "../../../engine/store/store"

/** Only node receipt evidence, never a computed hash or a transport error, determines failure. */
export function isFailedSubmission(
  receipt: Pick<ReorgTxReceiptLike, "status" | "executionResult">,
): boolean {
  return receipt.status === TxStatus.DROPPED || isRevertedInclusion(receipt)
}

/** Whether the node refused the tx when it was sent: it entered no mempool, and never will. */
export function refusedOnSend(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause)
    if (e instanceof TxRejectedError) return true
  return false
}

/** The pending transaction a node named when it refused one spending the same notes. */
export function conflictingPendingTx(err: unknown): Hex | undefined {
  for (let e: unknown = err; e !== undefined; e = e instanceof Error ? e.cause : undefined) {
    const hash = /Nullifier conflict with existing tx (0x[0-9a-fA-F]{64})/.exec(
      diagnosticText(e),
    )?.[1]
    if (hash) return hash.toLowerCase() as Hex
  }
  return undefined
}

export interface SubmissionTracker {
  /** The hash emitted at the submit boundary; undefined until then. */
  readonly txHash: Hex | undefined
  /**
   * The hash while the transaction may still land, else null: nothing was submitted, or a receipt
   * says dropped or reverted, unless `mayLand` holds for it. Never rejects — an unreachable node
   * keeps the hash, because ambiguity resolves in favour of the transaction existing.
   */
  survived(
    node: Pick<AztecNode, "getTxReceipt">,
    mayLand?: (receipt: { status: TxStatus }) => boolean | Promise<boolean>,
  ): Promise<Hex | null>
  /** Detach the listener. */
  stop(): void
}

/**
 * Watches one operation across the submit boundary. The wallet awaits the flow's `onTxHash`, which
 * saves the hash on the operation and the flow's own records in one write, then emits
 * `ProvingStage.Mining` with it just before `aztecNode.sendTx`. A rejection before Mining sent
 * nothing; one after it says nothing about whether the transaction reached the node, and only a
 * receipt does.
 */
export function trackSubmission(
  progress: ReadonlyStore<ProvingProgress>,
  operationId: string,
): SubmissionTracker {
  let txHash: Hex | undefined

  // Heard from now on: a stage an earlier try of the operation left is not this one's.
  const off = progress.subscribe(() => {
    const entry = progress.get().stages[operationId]
    if (txHash || entry?.stage !== ProvingStage.Mining || !entry.txHash) return
    txHash = entry.txHash as Hex
  })

  return {
    get txHash() {
      return txHash
    },
    async survived(node, mayLand) {
      if (!txHash) return null
      // No receipt is not evidence of failure.
      const receipt = await bestEffort("unknown", node.getTxReceipt(TxHash.fromString(txHash)))
      const failed = receipt && isFailedSubmission(receipt) && !(await mayLand?.(receipt))
      return failed ? null : txHash
    },
    stop: off,
  }
}
