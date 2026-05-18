/**
 * Structural typing for the Aztec node access the pending-hint poller needs.
 *
 * Just here to avoid pulling Aztec runtime types in.
 */

/**
 * String mirror of Aztec's `TxStatus` enum. Values match the lowercase
 * strings the SDK serializes (e.g. `TxStatus.PENDING === "pending"`).
 */
export type AztecReceiptStatus =
  | "dropped"
  | "pending"
  | "proposed"
  | "checkpointed"
  | "proven"
  | "finalized"

export interface TxReceiptLike {
  status: AztecReceiptStatus
  /** Undefined while the tx is still in mempool / proposed-without-block. */
  blockNumber?: number
}

export interface NodeLike {
  getTxReceipt(txHash: string): Promise<TxReceiptLike>
}
