import { TxHash } from "@aztec-labs/stdlib/tx"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { ReorgNodeLike } from "../../core/services/chain/receiptTypes"
import {
  reorgPass,
  type ReorgOperationStore,
  type ReorgPassDeps,
  type ReorgTransactionStore,
  type ReorgWithdrawalStore,
} from "./reorgPass"
import type { Service } from "./service"
import { task, within, type Task } from "./runtime"

export interface ReorgDeps {
  wallet: Service<Pick<ObsidionWallet, "node" | "advance" | "networkId">>
  transfers: ReorgTransactionStore
  withdrawals: ReorgWithdrawalStore
  operations: ReorgOperationStore
  broadcasts: ReorgPassDeps["broadcasts"]
  /** The withdrawal tracker: it re-reads each burn's receipt and `$isWithdrawalSpent`. */
  tracker: Task
  /** The page's wall time, ms epoch. */
  now: () => number
}

/** Status and executionResult pass through as the @aztec enums; block fields become plain values. */
const receipts = (node: ObsidionWallet["node"]): ReorgNodeLike => ({
  getTxReceipt: async (txHash) => {
    const receipt = await node.getTxReceipt(TxHash.fromString(txHash))
    return {
      status: receipt.status,
      blockNumber: receipt.blockNumber !== undefined ? Number(receipt.blockNumber) : undefined,
      blockHash: receipt.blockHash?.toString(),
      executionResult: receipt.executionResult,
    }
  },
})

/**
 * Rewrites the session's unfinalized records from their receipts every 30 s while the page is shown.
 * A woken pass then wakes the withdrawal tracker without waiting for it and, once the boot settled,
 * syncs the PXE.
 */
export function reorg({
  wallet,
  transfers,
  withdrawals,
  operations,
  broadcasts,
  tracker,
  now,
}: ReorgDeps): Task {
  const pass = reorgPass({
    transactionStorage: transfers,
    withdrawalStorage: withdrawals,
    operationStorage: operations,
    broadcasts,
    now,
  })
  return task("reorg", {
    needs: { wallet },
    every: 30_000,
    async run({ wallet, signal, woken, wake, reached }) {
      // Awaited whole: the next pass resumes where this one stopped.
      await pass({ node: receipts(wallet.node), networkId: wallet.networkId })
      if (!woken || signal.aborted) return
      void wake(tracker)
      // Before it, the boot holds its anchor.
      if (reached("settled")) await within(wallet.advance(), "PXE sync", { signal })
    },
  })
}
