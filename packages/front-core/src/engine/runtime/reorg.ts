import { TxHash } from "@aztec-labs/stdlib/tx"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { ReorgNodeLike } from "../../core/services/chain/receiptTypes"
import {
  reorgPass,
  type ReorgOperationStore,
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
  tracker: Task
  now: () => number
}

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

export function reorg({
  wallet,
  transfers,
  withdrawals,
  operations,
  tracker,
  now,
}: ReorgDeps): Task {
  const pass = reorgPass({
    transactionStorage: transfers,
    withdrawalStorage: withdrawals,
    operationStorage: operations,
    now,
  })
  return task("reorg", {
    needs: { wallet },
    every: 30_000,
    async run({ wallet, signal, woken, wake, reached }) {
      await pass({ node: receipts(wallet.node), networkId: wallet.networkId })
      if (!woken || signal.aborted) return
      void wake(tracker)
      if (reached("settled")) await within(wallet.advance(), "PXE sync", { signal })
    },
  })
}
