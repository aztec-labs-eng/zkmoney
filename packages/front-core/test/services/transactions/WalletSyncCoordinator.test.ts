import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IStorageAdapter } from "../../../src/core/storages/adapter"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { globalEventEmitter } from "../../../src/core/services/GlobalEventEmitter"
import { WalletSyncCoordinator } from "../../../src/core/services/transactions/WalletSyncCoordinator"
import { fakeIncomingTokenTx, makeScheduler } from "../../utils/xmtpReceiveFixtures"

const ME = "0x" + "aa".repeat(32)

function memStorage(): IStorageAdapter {
  const m = new Map<string, string>()
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
    clear: async () => m.clear(),
  }
}

function harness(opts: { head?: () => number; balance?: () => bigint } = {}) {
  const writes: { scope: string; token: string; balance: bigint; anchor?: number }[] = []
  const txs: { status: string; action?: string; txHash: string; timestamp: number }[] = []
  const withdrawalListeners = new Set<(r: readonly WithdrawalRecord[]) => void>()
  const listIncoming = vi.fn(async () => [])
  const readBalance = vi.fn(async () => opts.balance?.() ?? 0n)
  const scheduler = makeScheduler()
  const coordinator = new WalletSyncCoordinator({
    source: { headBlock: async () => opts.head?.() ?? 100, listIncoming, readBalance },
    storage: memStorage(),
    transactionStore: {
      hasTxHash: async () => false,
      addIncomingTokenTransaction: async (input) => ({
        tx: fakeIncomingTokenTx(input),
        inserted: true,
      }),
    },
    tags: { resolveL2: async () => null },
    contacts: { findByL2Address: async () => null },
    token: { address: "0xtok", symbol: "DAI", decimals: 18 },
    balance: {
      store: {
        updateBalance: async (scope, token, balance, anchor) =>
          void writes.push({ scope, token, balance, anchor }),
      },
      scope: "net:me",
      tokenAddress: "0xtok",
    },
    transactions: { getTransactions: async () => txs as never },
    withdrawals: {
      list: () => [],
      onListChanged: (l) => {
        withdrawalListeners.add(l)
        return () => withdrawalListeners.delete(l)
      },
    },
    scheduler,
  })
  const ctx = { accountAddress: ME, accountTag: "me", networkId: "net" }
  return {
    coordinator,
    ctx,
    writes,
    txs,
    listIncoming,
    readBalance,
    scheduler,
    withdrawalListeners,
  }
}

/** Fires the debounce and lets the resulting tick settle. */
const flushRefresh = async () => {
  await vi.advanceTimersByTimeAsync(600)
}

describe("WalletSyncCoordinator", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("reads the balance on the synced tick and writes it with the anchor; UI never fetches", async () => {
    const h = harness({ balance: () => 42n })
    await h.coordinator.start(h.ctx)
    expect(h.readBalance).toHaveBeenCalledTimes(1)
    expect(h.writes).toEqual([{ scope: "net:me", token: "0xtok", balance: 42n, anchor: 100 }])
    h.coordinator.stop()
  })

  it("refresh() ticks the active coordinator and is a no-op without one", async () => {
    await expect(WalletSyncCoordinator.refresh()).resolves.toBeUndefined()
    const h = harness()
    await h.coordinator.start(h.ctx)
    await WalletSyncCoordinator.refresh()
    expect(h.readBalance).toHaveBeenCalledTimes(2)
    h.coordinator.stop()
    await WalletSyncCoordinator.refresh()
    expect(h.readBalance).toHaveBeenCalledTimes(2)
  })

  it("a new terminal send triggers one debounced refresh; pending progress and receives do not", async () => {
    const h = harness()
    await h.coordinator.start(h.ctx)
    expect(h.readBalance).toHaveBeenCalledTimes(1)

    h.txs.push({ status: "pending", txHash: "0x1", timestamp: 1 })
    globalEventEmitter.emitTransactionsUpdated()
    await flushRefresh()
    expect(h.readBalance).toHaveBeenCalledTimes(1)

    // The tick's own receive insert must not re-trigger the tick.
    h.txs.push({ status: "success", action: "receive", txHash: "0x2", timestamp: 2 })
    globalEventEmitter.emitTransactionsUpdated()
    await flushRefresh()
    expect(h.readBalance).toHaveBeenCalledTimes(1)

    h.txs[0].status = "success"
    globalEventEmitter.emitTransactionsUpdated()
    globalEventEmitter.emitTransactionsUpdated() // race legs collapse into one refresh
    await flushRefresh()
    expect(h.readBalance).toHaveBeenCalledTimes(2)
    h.coordinator.stop()
  })

  it("a withdrawal leaving `submitting` triggers a refresh", async () => {
    const h = harness()
    await h.coordinator.start(h.ctx)
    const record = { localId: "wdraw_1", phase: "l2_mined" } as WithdrawalRecord
    h.withdrawalListeners.forEach((l) => l([record]))
    await flushRefresh()
    expect(h.readBalance).toHaveBeenCalledTimes(2)
    h.coordinator.stop()
  })

  it("stop() drops the store watches and the pending refresh", async () => {
    const h = harness()
    await h.coordinator.start(h.ctx)
    h.txs.push({ status: "success", txHash: "0x1", timestamp: 1 })
    globalEventEmitter.emitTransactionsUpdated()
    h.coordinator.stop()
    await flushRefresh()
    globalEventEmitter.emitTransactionsUpdated()
    await flushRefresh()
    expect(h.readBalance).toHaveBeenCalledTimes(1)
  })
})
