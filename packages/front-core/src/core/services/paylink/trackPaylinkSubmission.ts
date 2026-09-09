import {
  provingProgress,
  ProvingStage,
  type ProvingProgressEvent,
} from "@obsidion/proving-progress"
import { TxHash, TxStatus } from "@aztec/stdlib/tx"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import type { Hex } from "viem"
import type { WithdrawalStorage } from "../bridge/WithdrawalStorage"
import { isRevertedInclusion, type ReorgTxReceiptLike } from "../chain/receiptTypes"

const activeSubmissions = new Set<string>()
export const isPaylinkSubmissionActive = (localId: string) => activeSubmissions.has(localId)

/** Only node receipt evidence, never a computed hash or transport error, determines failure. */
export function isFailedPaylinkSubmission(
  receipt: Pick<ReorgTxReceiptLike, "status" | "executionResult">,
): boolean {
  return receipt.status === TxStatus.DROPPED || isRevertedInclusion(receipt)
}

export function trackPaylinkSubmission(
  store: WithdrawalStorage,
  localId: string,
  operationId: string,
) {
  let txHash: Hex | undefined
  let write = Promise.resolve()
  activeSubmissions.add(localId)
  const onMining = (event: ProvingProgressEvent) => {
    if (event.operationId !== operationId || event.stage !== ProvingStage.Mining || !event.txHash)
      return
    txHash = event.txHash as Hex
    // Best-effort: a storage failure must not fail a burn that is already on chain.
    write = store.patch(localId, { phase: "submitting", l2TxHash: txHash }).then(
      () => {},
      () => {},
    )
  }
  provingProgress.on("stage-start", onMining)
  return {
    async recover(node: Pick<AztecNode, "getTxReceipt">) {
      await write
      if (!txHash) return null
      // A failed lookup is ambiguous: retain the hash so the background tracker can retry.
      const receipt = await node.getTxReceipt(TxHash.fromString(txHash)).catch(() => undefined)
      if (receipt && isFailedPaylinkSubmission(receipt)) return null
      return store.get(localId)
    },
    async stop() {
      provingProgress.off("stage-start", onMining)
      try {
        await write
      } finally {
        activeSubmissions.delete(localId)
      }
    },
  }
}
