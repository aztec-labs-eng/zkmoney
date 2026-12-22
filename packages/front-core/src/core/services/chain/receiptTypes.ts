import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"

export interface ReorgTxReceiptLike {
  status: TxStatus
  blockNumber?: number
  blockHash?: string
  executionResult?: TxExecutionResult
}

export const INCLUDED_TIERS: ReadonlySet<TxStatus> = new Set([
  TxStatus.PROPOSED,
  TxStatus.CHECKPOINTED,
  TxStatus.PROVEN,
])

export function isRevertedInclusion(receipt: ReorgTxReceiptLike): boolean {
  const status = receipt.status
  return (
    receipt.executionResult === TxExecutionResult.REVERTED &&
    (status === TxStatus.FINALIZED || INCLUDED_TIERS.has(status))
  )
}

export function hasBlockMoved(
  stored: { blockNumber?: number; blockHash?: string },
  fromReceipt: { blockNumber?: number; blockHash?: string },
): boolean {
  const numberMoved =
    stored.blockNumber !== undefined &&
    fromReceipt.blockNumber !== undefined &&
    stored.blockNumber !== fromReceipt.blockNumber
  const hashMoved =
    stored.blockHash !== undefined &&
    fromReceipt.blockHash !== undefined &&
    stored.blockHash !== fromReceipt.blockHash
  return numberMoved || hashMoved
}

export interface ReorgNodeLike {
  getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike>
}
