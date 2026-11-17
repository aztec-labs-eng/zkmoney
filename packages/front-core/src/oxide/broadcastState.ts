import { TxHash } from "@aztec-labs/stdlib/tx"
import type { ObsidionWallet } from "@obsidion/sdk"
import { isFailedSubmission } from "../core/services/transactions/trackSubmission"
import type { BroadcastTxState } from "../engine/sipaBroadcasts"

/** Where a sent broadcast stands. An unreachable node reads as `pending`: nothing is repeated on a guess. */
export async function broadcastState(
  wallet: Pick<ObsidionWallet, "node">,
  txHash: string,
): Promise<BroadcastTxState> {
  try {
    const receipt = await wallet.node.getTxReceipt(TxHash.fromString(txHash))
    if (isFailedSubmission(receipt)) return "dropped"
    return receipt.blockNumber !== undefined ? "included" : "pending"
  } catch {
    return "pending"
  }
}
