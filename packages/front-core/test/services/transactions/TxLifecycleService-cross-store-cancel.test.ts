/**
 * Pre-submit cancel routing. The cross-store router dispatches a cancel to the
 * store that owns the queueId: send/paylink rows to TransactionStorage
 * (CANCELLED, monotonic), withdraw rows to WithdrawalStorage (phase `failed` +
 * `cancelReason: "before-signing"`). Routing is registry-first with a
 * persisted-row probe against WithdrawalStorage on a registry miss.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { provingProgress } from "@obsidion/proving-progress"
import { QueueStatus } from "@obsidion/sdk"
import {
  AccountStorage,
  NetworkStorage,
  TransactionStorage,
  TxLifecycleService,
  WithdrawalStorage,
  type WithdrawalRecord,
} from "../../../src/core"
import { TransactionTracker } from "../../../src/core/services/transactions/TransactionTracker"
import type { TokenInTxService } from "../../../src/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"

const resetSingletons = () => {
  ;(AccountStorage as unknown as { instance: AccountStorage | null }).instance = null
  ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
  ;(NetworkStorage as unknown as { instance: NetworkStorage | null }).instance = null
  ;(TransactionTracker as unknown as { instance: TransactionTracker | null }).instance = null
  ;(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null }).instance = null
  TxLifecycleService.reset()
}

const sampleWithdrawal = (localId: string): WithdrawalRecord => ({
  localId,
  recipient: "0x1234567890abcdef1234567890abcdef12345678" as Address,
  recipientProvenance: "saved-recipient",
  amount: "5.0",
  tokenSymbol: "BOLD",
  phase: "submitting",
  startTime: 1_700_000_000_000,
})

const setup = async () => {
  resetSingletons()
  const adapter = new InMemoryStorageAdapter()
  AccountStorage.get(adapter)
  const transactions = TransactionStorage.get(adapter)
  const lifecycle = TxLifecycleService.get()
  return { adapter, transactions, lifecycle }
}

const sampleToken = (): TokenInTxService => ({
  name: "BOLD",
  decimals: 6,
  logo: "https://example.com/bold.png",
  price: 1,
  symbol: "BOLD",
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

  it("routes a withdraw row's cancel to WithdrawalStorage (failed + before-signing)", async () => {
    const { adapter, lifecycle } = await setup()
    const withdrawals = WithdrawalStorage.get(adapter)
    await withdrawals.load()

    await lifecycle.recordPreSubmitWithdrawRow(sampleWithdrawal("wdraw-1"))
    await lifecycle.cancelPreSubmitByQueueId("wdraw-1")

    const record = withdrawals.get("wdraw-1")
    expect(record?.phase).toBe("failed")
    expect(record?.cancelReason).toBe("before-signing")
  })

  it("falls back to the WithdrawalStorage persisted-row probe on a registry miss", async () => {
    const { adapter, lifecycle } = await setup()
    const withdrawals = WithdrawalStorage.get(adapter)
    await withdrawals.load()

    // Persist the row directly (no registry entry) to simulate a cold-launch
    // replay where the in-memory registry is empty.
    await withdrawals.create(sampleWithdrawal("wdraw-2"))
    await lifecycle.cancelPreSubmitByQueueId("wdraw-2")

    expect(withdrawals.get("wdraw-2")?.phase).toBe("failed")
    expect(withdrawals.get("wdraw-2")?.cancelReason).toBe("before-signing")
  })
})
