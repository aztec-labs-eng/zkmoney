/**
 * Structural `PendingHintNodeLike` adapter built over an `obsidionWallet`.
 * Front-core stays `@aztec`-free at runtime — `TxHash` is lazy-imported on
 * first call. Both `PendingHintPollerMount` and `XmtpInboxReceiverDriverMount`
 * use this so the adapter shape never drifts between mounts.
 */

import type {
  PendingHintNodeLike,
  PendingHintTxReceiptLike,
} from "@obsidion/front-core"

type ObsidionWalletLike = {
  node: {
    getTxReceipt: (txHash: unknown) => Promise<{
      status: string
      blockNumber?: number
    }>
  }
}

export function createNodeAdapter(obsidionWallet: ObsidionWalletLike): PendingHintNodeLike {
  return {
    getTxReceipt: async (txHash: string): Promise<PendingHintTxReceiptLike> => {
      const { TxHash } = await import("@aztec/stdlib/tx")
      const receipt = await obsidionWallet.node.getTxReceipt(TxHash.fromString(txHash))
      return {
        status: receipt.status as PendingHintTxReceiptLike["status"],
        blockNumber: receipt.blockNumber,
      }
    },
  }
}
