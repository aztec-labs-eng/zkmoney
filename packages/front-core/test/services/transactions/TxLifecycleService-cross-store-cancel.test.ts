/**
 * Pre-submit cancel characterization. The cross-store router this file used to
 * exercise collapsed with the withdrawal-stack removal: every pre-submit synth
 * row lives in TransactionStorage, and the row-source registry survives only
 * as the extension point for a future second store.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import { QueueStatus } from "@obsidion/sdk"
import {
  AccountStorage,
  NetworkStorage,
  TransactionStorage,
  TxLifecycleService,
} from "../../../src/core"
import { TransactionTracker } from "../../../src/core/services/transactions/TransactionTracker"
import type { TokenInTxService } from "../../../src/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"

const resetSingletons = () => {
  ;(AccountStorage as unknown as { instance: AccountStorage | null }).instance = null
  ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
  ;(NetworkStorage as unknown as { instance: NetworkStorage | null }).instance = null
  ;(TransactionTracker as unknown as { instance: TransactionTracker | null }).instance = null
  TxLifecycleService.reset()
}

const setup = async () => {
  resetSingletons()
  const adapter = new InMemoryStorageAdapter()
  AccountStorage.get(adapter)
  const transactions = TransactionStorage.get(adapter)
  const lifecycle = TxLifecycleService.get()
  return { adapter, transactions, lifecycle }
}

const sampleToken = (): TokenInTxService => ({
  name: "USDC",
  decimals: 6,
  logo: "https://example.com/usdc.png",
  price: 1,
  symbol: "USDC",
  address: "0xtoken",
  amount: 5,
  hasUnknownAmount: false,
})

describe("TxLifecycleService — pre-submit cancel", () => {
  beforeEach(() => {
    resetSingletons()
    provingProgress.emitReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    provingProgress.emitReset()
    TxLifecycleService.reset()
  })

  it("cancels a pre-submit send row via TransactionStorage (CANCELLED, monotonic)", async () => {
    const { lifecycle, transactions } = await setup()
    await lifecycle.recordPreSubmitSendRow("q-send-1", "op-1", {
      token: sampleToken(),
      recipient: "0xrecipient",
    })

    await lifecycle.cancelPreSubmitByQueueId("q-send-1")

    const txs = await transactions.getTransactions()
    expect(txs).toHaveLength(1)
    expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
  })

  it("register/unregister row source is idempotent bookkeeping around cancel", async () => {
    const { lifecycle, transactions } = await setup()
    await lifecycle.recordPreSubmitSendRow("q-send-2", "op-2", {
      token: sampleToken(),
      recipient: "0xrecipient",
    })
    lifecycle.registerRowSource("q-send-2", "transaction")

    await lifecycle.cancelPreSubmitByQueueId("q-send-2")
    // A second unregister (already freed on terminalization) must not throw.
    lifecycle.unregisterRowSource("q-send-2")

    const txs = await transactions.getTransactions()
    expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
  })
})
