import { TxHash } from "@aztec-labs/stdlib/tx"
import { bestEffort } from "@obsidion/core/errors"
import type { ObsidionWallet } from "@obsidion/sdk"
import { isFailedSubmission } from "../../core/services/transactions/trackSubmission"
import type { BroadcastTxState } from "./sipaBroadcasts"

export async function broadcastState(
  wallet: Pick<ObsidionWallet, "node">,
  txHash: string,
): Promise<BroadcastTxState> {
  const read = async (): Promise<BroadcastTxState> => {
    const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
    if (isFailedSubmission(receipt)) return "dropped"
    return receipt.blockNumber !== undefined ? "included" : "pending"
  }
  return (await bestEffort("tx.receiptUnread", read())) ?? "pending"
}
