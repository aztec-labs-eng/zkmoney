// Shared structural receipt shape for reorg-aware code. Keeps front-core
// @aztec-free: platform layers adapt a real node client to ReorgNodeLike.

/** v5 six-tier tx status. Mirrors @aztec TxStatus values without importing them. */
export type L2TxTier = "dropped" | "pending" | "proposed" | "checkpointed" | "proven" | "finalized"

/** Tx receipt as reorg code consumes it. `status` may carry unknown future values. */
export interface ReorgTxReceiptLike {
  status: L2TxTier | string
  blockNumber?: number
  blockHash?: string
  /**
   * Execution outcome of an included/finalized tx. "reverted" is terminal-failed regardless of
   * tier; undefined (adapter lacks the field) can never vouch a failed row back to SUCCESS.
   */
  executionResult?: "success" | "reverted"
}

/** Tiers where the tx is in a block (reorg-able until finalized). */
export const INCLUDED_TIERS: ReadonlySet<string> = new Set(["proposed", "checkpointed", "proven"])

/** Minimal node surface for receipt lookups. */
export interface ReorgNodeLike {
  getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike>
}
