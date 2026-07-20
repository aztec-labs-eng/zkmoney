// Shared structural receipt shape for reorg-aware code. Keeps front-core
// @aztec-free: platform layers adapt a real node client to ReorgNodeLike.

/** v5 six-tier tx status. Mirrors @aztec TxStatus values without importing them. */
export type L2TxTier = "dropped" | "pending" | "proposed" | "checkpointed" | "proven" | "finalized"

/** Tx receipt as reorg code consumes it. `status` may carry unknown future values. */
export interface ReorgTxReceiptLike {
  status: L2TxTier | string
  blockNumber?: number
  blockHash?: string
}

/** Minimal node surface for receipt lookups. */
export interface ReorgNodeLike {
  getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike>
}
