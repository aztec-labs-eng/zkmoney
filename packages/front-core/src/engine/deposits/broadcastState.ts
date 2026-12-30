import { TxHash, TxStatus } from "@aztec-labs/stdlib/tx"
import { bestEffort } from "@obsidion/core/errors"
import type { ObsidionWallet } from "@obsidion/sdk"
import { isFailedSubmission } from "../../core/services/transactions/trackSubmission"
import type { BroadcastTxState } from "./sipaBroadcasts"

/** Where a sent broadcast stands. An unreachable node reads as `pending`: nothing is repeated on a guess. */
export async function broadcastState(
  wallet: Pick<ObsidionWallet, "node">,
  txHash: string,
): Promise<BroadcastTxState> {
  const read = async (): Promise<BroadcastTxState> => {
    const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
    if (isFailedSubmission(receipt)) return "dropped"
    if (receipt.status === TxStatus.FINALIZED) return "finalized"
    return receipt.blockNumber !== undefined ? "included" : "pending"
  }
  return (await bestEffort("tx.receiptUnread", read())) ?? "pending"
}
