import { bestEffort, diagnosticText } from "@obsidion/core/errors"
import { ProvingStage } from "@obsidion/core/types"
import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { TxRejectedError } from "@obsidion/sdk"
import type { Hex } from "viem"
import { isRevertedInclusion, type ReorgTxReceiptLike } from "../chain/receiptTypes"
import type { ProvingProgress } from "../../../engine/runtime/prover"
import type { ReadonlyStore } from "../../../engine/store/store"

export function isFailedSubmission(
  receipt: Pick<ReorgTxReceiptLike, "status" | "executionResult">,
): boolean {
  return receipt.status === TxStatus.DROPPED || isRevertedInclusion(receipt)
}

export function refusedOnSend(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause)
    if (e instanceof TxRejectedError) return true
  return false
}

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
  readonly txHash: Hex | undefined
  survived(
    node: Pick<AztecNode, "getTxReceipt">,
    mayLand?: (receipt: { status: TxStatus }) => boolean,
  ): Promise<Hex | null>
  stop(): void
}

export function trackSubmission(
  progress: ReadonlyStore<ProvingProgress>,
  operationId: string,
): SubmissionTracker {
  let txHash: Hex | undefined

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
      const receipt = await bestEffort("unknown", node.getTxReceipt(TxHash.fromString(txHash)))
      return receipt && isFailedSubmission(receipt) && !mayLand?.(receipt) ? null : txHash
    },
    stop: off,
  }
}
