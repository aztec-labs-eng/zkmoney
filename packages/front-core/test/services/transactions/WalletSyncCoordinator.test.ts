import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IStorageAdapter } from "../../../src/core/storages/adapter"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { globalEventEmitter } from "../../../src/core/services/GlobalEventEmitter"
import { WalletSyncCoordinator } from "../../../src/core/services/transactions/WalletSyncCoordinator"
import { BalanceStorage } from "../../../src/core/storages/BalanceStorage"
import type { ScannedTransferEvent, ScannedWithdrawEvent } from "@obsidion/sdk"
import { fakeIncomingTokenTx, makeScheduler } from "../../utils/xmtpReceiveFixtures"
import { logger } from "../../../src/utils/logger"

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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

/** Canonical block hashes of a fake chain; a test rewrites entries to stage a reorg. */
function fakeChain() {
  const replaced = new Map<number, string>()
  return {
    hashOf: (block: number) => replaced.get(block) ?? `0xh${block}`,
    /** Every block from `fromBlock` up now has a different hash, as after a reorg. */
    reorgFrom: (fromBlock: number, upTo = fromBlock + 1000) => {
      for (let b = fromBlock; b <= upTo; b++) replaced.set(b, `0xreorg${b}`)
    },
  }
}

function harness(
  opts: {
    head?: () => number
    balance?: () => bigint
    /** PXE synced block; head follows it unless `head` is given. */
    anchor?: () => number
    withdrawals?: () => WithdrawalRecord[]
    /** The account's own burns the snapshot reports for the chunk. */
    burns?: () => ScannedWithdrawEvent[]
    chain?: ReturnType<typeof fakeChain>
    /** Source without anchor hashes or burns (event-only), so nothing can be reconciled. */
    chainIdentity?: boolean
    /** Defaults to on; a front that does not render the flag leaves it off. */
    flagDroppedNotes?: boolean
    sourceTimeoutMs?: number
  } = {},
) {
  const writes: { scope: string; token: string; balance: bigint; anchor?: number }[] = []
  const txs: { status: string; action?: string; txHash: string; timestamp: number }[] = []
  const withdrawalListeners = new Set<(r: readonly WithdrawalRecord[]) => void>()
  const anchor = () => opts.anchor?.() ?? 100
  const listIncoming = vi.fn(async (): Promise<ScannedTransferEvent[]> => [])
  const readBalance = vi.fn(async () => opts.balance?.() ?? 0n)
  const chain = opts.chain ?? fakeChain()
  const identity = opts.chainIdentity ?? true
  const source = {
    headBlock: vi.fn(async () => opts.head?.() ?? anchor()),
    anchorBlock: vi.fn(async () => anchor()),
    listIncoming,
    readSnapshot: vi.fn(async () => ({
      events: await listIncoming(),
      balance: await readBalance(),
      anchorBlock: anchor(),
      ...(identity
        ? { anchorBlockHash: chain.hashOf(anchor()), withdrawals: opts.burns?.() ?? [] }
        : {}),
    })),
    ...(identity ? { blockHash: vi.fn(async (block: number) => chain.hashOf(block)) } : {}),
  }
  const transactions = { getTransactions: vi.fn(async () => txs as never) }
  const tags = { resolveL2: vi.fn(async (): Promise<null> => null) }
  const balanceStore = {
    updateBalance: vi.fn(
      async (scope: string, token: string, balance: bigint, anchor?: number) =>
        void writes.push({ scope, token, balance, anchor }),
    ),
  }
  const markNoteDropped = vi.fn(async (_hashes: string[]) => {})
  const scheduler = makeScheduler()
  const coordinator = new WalletSyncCoordinator({
    source,
    storage: memStorage(),
    transactionStore: {
      hasTxHash: async () => false,
      addIncomingTokenTransaction: async (input) => ({
        tx: fakeIncomingTokenTx(input),
        inserted: true,
      }),
      markNoteDropped,
    },
    tags,
    contacts: { findByL2Address: async () => null },
    token: { address: "0xtok", symbol: "DAI", decimals: 18 },
    balance: {
      store: balanceStore,
      scope: "net:me",
      tokenAddress: "0xtok",
    },
    transactions,
    withdrawals: {
      list: () => opts.withdrawals?.() ?? [],
      onListChanged: (l) => {
        withdrawalListeners.add(l)
        return () => withdrawalListeners.delete(l)
      },
    },
    scheduler,
    flagDroppedNotes: opts.flagDroppedNotes ?? true,
    ...(opts.sourceTimeoutMs !== undefined ? { sourceTimeoutMs: opts.sourceTimeoutMs } : {}),
  })
  const ctx = { accountAddress: ME, accountTag: "me", networkId: "net" }
  return {
    coordinator,
    ctx,
    writes,
    txs,
    listIncoming,
    readBalance,
    markNoteDropped,
    scheduler,
    withdrawalListeners,
    source,
    transactions,
    tags,
    balanceStore,
  }
}

const OTHER = "0x" + "bb".repeat(32)

function transfer(
  over: Partial<ScannedTransferEvent> & Pick<ScannedTransferEvent, "blockNumber" | "amount">,
): ScannedTransferEvent {
  return { txHash: `0xtx${over.blockNumber}`, from: OTHER, to: ME, ...over }
}

function burn(blockNumber: number, amount: bigint, txHash = `0xburn${blockNumber}`) {
  return {
    txHash,
    blockNumber,
    amount,
    l1Recipient: "0x" + "cc".repeat(20),
  } as ScannedWithdrawEvent
}

/** A fresh coordinator whose baseline is `(100, balance)`; the caller then moves anchor and balance. */
async function reconciling(
  initialBalance: bigint,
  opts: { chainIdentity?: boolean; flagDroppedNotes?: boolean } = {},
) {
  const state = {
    anchor: 100,
    balance: initialBalance,
    events: [] as ScannedTransferEvent[],
    burns: [] as ScannedWithdrawEvent[],
  }
  const chain = fakeChain()
  const h = harness({
    anchor: () => state.anchor,
    balance: () => state.balance,
    burns: () => state.burns,
    chain,
    chainIdentity: opts.chainIdentity,
    flagDroppedNotes: opts.flagDroppedNotes,
  })
  h.listIncoming.mockImplementation(async () => state.events)
  const integrity: unknown[] = []
  const onIntegrity = (d: unknown) => void integrity.push(d)
  globalEventEmitter.onSyncIntegrity(onIntegrity)
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => {})
  await h.coordinator.start(h.ctx)
  const done = () => {
    h.coordinator.stop()
    globalEventEmitter.offSyncIntegrity(onIntegrity)
    warn.mockRestore()
  }
  return { ...h, state, chain, integrity, warn, done }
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

  it("refresh() ticks the active coordinator", async () => {
    const h = harness()
    await h.coordinator.start(h.ctx)
    await WalletSyncCoordinator.refresh()
    expect(h.readBalance).toHaveBeenCalledTimes(2)
    h.coordinator.stop()
  })

  it("refresh() before any coordinator started settles after the next start's first tick", async () => {
    let settled = false
    const early = WalletSyncCoordinator.refresh().then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(settled).toBe(false)

    const h = harness({ balance: () => 7n })
    await h.coordinator.start(h.ctx)
    await early
    expect(settled).toBe(true)
    expect(h.writes).toHaveLength(1) // the balance was really read before the caller resumed
    h.coordinator.stop()
  })

  it("refresh() with no coordinator ever starting gives up after the wait cap", async () => {
    let settled = false
    void WalletSyncCoordinator.refresh().then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(59_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(settled).toBe(true)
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

  it("quiesce() stops the mounted coordinator and waits for its pass in flight", async () => {
    const h = harness()
    const late = deferred<bigint>()
    const entered = deferred<void>()
    await h.coordinator.start(h.ctx)
    h.readBalance.mockImplementationOnce(() => {
      entered.resolve()
      return late.promise
    })
    const tick = h.coordinator.tickNow()
    await entered.promise
    let stopped = false
    const stopping = WalletSyncCoordinator.quiesce().then(() => {
      stopped = true
    })
    await Promise.resolve()
    expect(stopped).toBe(false)
    late.resolve(1n)
    await tick
    await stopping
    expect(stopped).toBe(true)
    // Nothing is mounted any more: a refresh waits for the next start instead of ticking.
    expect(h.readBalance).toHaveBeenCalledTimes(2)
    globalEventEmitter.emitTransactionsUpdated()
    await flushRefresh()
    expect(h.readBalance).toHaveBeenCalledTimes(2)
    WalletSyncCoordinator.resume()
  })

  it("quiesce() waits for a source read whose timeout already failed the tick", async () => {
    const h = harness({ sourceTimeoutMs: 50 })
    await h.coordinator.start(h.ctx)
    const late = deferred<bigint>()
    h.readBalance.mockImplementationOnce(() => late.promise)
    const tick = h.coordinator.tickNow()
    await vi.advanceTimersByTimeAsync(60) // the bounded read timed out; PXE work is still running
    await tick
    let stopped = false
    const stopping = WalletSyncCoordinator.quiesce().then(() => {
      stopped = true
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(stopped).toBe(false)
    late.resolve(1n)
    await stopping
    expect(stopped).toBe(true)
    WalletSyncCoordinator.resume()
  })

  it("quiesce() also waits for a coordinator a visibility change stopped while its read was running", async () => {
    const h = harness({ sourceTimeoutMs: 50 })
    await h.coordinator.start(h.ctx)
    const late = deferred<bigint>()
    h.readBalance.mockImplementationOnce(() => late.promise)
    const tick = h.coordinator.tickNow()
    await vi.advanceTimersByTimeAsync(60)
    await tick
    h.coordinator.stop() // the tab was hidden; the timed-out PXE read is still running
    let stopped = false
    const stopping = WalletSyncCoordinator.quiesce().then(() => {
      stopped = true
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(stopped).toBe(false)
    late.resolve(1n)
    await stopping
    expect(stopped).toBe(true)
    WalletSyncCoordinator.resume()
  })

  it("start() is refused while quiesced and runs again after resume()", async () => {
    await WalletSyncCoordinator.quiesce()
    const h = harness({ balance: () => 3n })
    await h.coordinator.start(h.ctx) // the tab was shown again during the reset
    expect(h.readBalance).not.toHaveBeenCalled()
    WalletSyncCoordinator.resume()
    await h.coordinator.start(h.ctx)
    expect(h.readBalance).toHaveBeenCalledTimes(1)
    h.coordinator.stop()
  })

  it("a start awaiting its baseline read when quiesce() runs never reaches the scanner", async () => {
    const h = harness({ balance: () => 3n })
    const baseline = deferred<never[]>()
    h.transactions.getTransactions.mockImplementationOnce(() => baseline.promise as never)
    const starting = h.coordinator.start(h.ctx) // the tab was shown; the start awaits storage
    await WalletSyncCoordinator.quiesce() // the reset began meanwhile
    baseline.resolve([])
    await starting
    expect(h.source.readSnapshot).not.toHaveBeenCalled()
    expect(h.readBalance).not.toHaveBeenCalled()
    expect(h.writes).toEqual([])
    // The abandoned start left no listener behind: a store change triggers nothing.
    globalEventEmitter.emitTransactionsUpdated()
    await flushRefresh()
    expect(h.readBalance).not.toHaveBeenCalled()
    WalletSyncCoordinator.resume()
    await h.coordinator.start(h.ctx)
    expect(h.readBalance).toHaveBeenCalledTimes(1)
    h.coordinator.stop()
  })

  it("quiesce() is a no-op with no coordinator mounted", async () => {
    await expect(WalletSyncCoordinator.quiesce()).resolves.toBeUndefined()
    WalletSyncCoordinator.resume()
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

  it("discards a timed-out snapshot even after a newer balance is persisted", async () => {
    const h = harness()
    const late = deferred<bigint>()
    const entered = deferred<void>()
    h.readBalance.mockImplementationOnce(() => {
      entered.resolve()
      return late.promise
    })
    h.readBalance.mockResolvedValue(20n)
    const storage = BalanceStorage.get(memStorage())
    h.balanceStore.updateBalance.mockImplementation((scope, token, value, anchor) =>
      storage.updateBalance(scope, token, value, anchor),
    )
    const started = h.coordinator.start(h.ctx)
    await entered.promise
    await vi.advanceTimersByTimeAsync(30_001)
    await started
    await h.coordinator.tickNow()
    expect(await storage.getBalance("net:me", "0xtok")).toBe(20n)
    late.resolve(100n)
    await vi.advanceTimersByTimeAsync(0)
    expect(await storage.getBalance("net:me", "0xtok")).toBe(20n)
    expect(h.balanceStore.updateBalance).toHaveBeenCalledTimes(1)
    h.coordinator.stop()
  })

  it("does not publish an in-flight snapshot after stop", async () => {
    const h = harness()
    const late = deferred<bigint>()
    const entered = deferred<void>()
    h.readBalance.mockImplementationOnce(() => {
      entered.resolve()
      return late.promise
    })
    const started = h.coordinator.start(h.ctx)
    await entered.promise
    h.coordinator.stop()
    late.resolve(100n)
    await started
    expect(h.writes).toEqual([])
  })

  it("does not restart or subscribe after stop during baseline hydration", async () => {
    const h = harness()
    const baseline = deferred<never>()
    h.transactions.getTransactions.mockImplementationOnce(() => baseline.promise)
    const started = h.coordinator.start(h.ctx)
    h.coordinator.stop()
    baseline.resolve([] as never)
    await started
    expect(h.source.readSnapshot).not.toHaveBeenCalled()
    expect(h.withdrawalListeners.size).toBe(0)
    expect(h.scheduler.pendingCount()).toBe(0)
  })

  it("publishes balance even when transfer attribution fails", async () => {
    const h = harness({ balance: () => 7n })
    h.listIncoming.mockResolvedValue([
      {
        from: "0xother",
        to: ME,
        txHash: "0xtx",
        amount: "7",
        blockNumber: 100,
        senderTag: "alice",
      },
    ])
    h.tags.resolveL2.mockRejectedValue(new Error("registry unavailable"))
    await h.coordinator.start(h.ctx)
    expect(h.writes).toEqual([{ scope: "net:me", token: "0xtok", balance: 7n, anchor: 100 }])
    h.coordinator.stop()
  })

  it("uses the snapshot anchor rather than the pre-sync anchor", async () => {
    const h = harness()
    h.source.anchorBlock.mockResolvedValue(90)
    await h.coordinator.start(h.ctx)
    expect(h.writes[0].anchor).toBe(100)
    h.coordinator.stop()
  })

  it("forces a shared full pass when refresh arrives during the head read", async () => {
    const h = harness()
    const head = deferred<number>()
    const entered = deferred<void>()
    h.source.headBlock.mockImplementationOnce(() => {
      entered.resolve()
      return head.promise
    })
    const started = h.coordinator.start(h.ctx)
    await entered.promise
    const first = WalletSyncCoordinator.refresh()
    const second = WalletSyncCoordinator.refresh()
    head.resolve(100)
    await Promise.all([started, first, second])
    expect(h.source.readSnapshot).toHaveBeenCalledTimes(2)
    expect(h.writes).toHaveLength(2)
    h.coordinator.stop()
  })
})

describe("WalletSyncCoordinator chunk reconciliation", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("the first chunk after start only baselines, even with an unfunded receive", async () => {
    const state = { events: [transfer({ blockNumber: 95, amount: "5" })] }
    const h = harness({ balance: () => 0n })
    h.listIncoming.mockImplementation(async () => state.events)
    const integrity: unknown[] = []
    globalEventEmitter.onSyncIntegrity((d) => integrity.push(d))
    await h.coordinator.start(h.ctx)
    expect(h.markNoteDropped).not.toHaveBeenCalled()
    expect(integrity).toEqual([])
    h.coordinator.stop()
    globalEventEmitter.cleanup()
  })

  it("flags a receive the balance never credited, emits syncIntegrity and warns", async () => {
    const r = await reconciling(0n)
    r.state.anchor = 110
    r.state.events = [transfer({ blockNumber: 105, amount: "5", txHash: "0xdropped" })]
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).toHaveBeenCalledWith(["0xdropped"])
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: ["0xdropped"] }])
    // The warning carries no amount and no hash: the logger is on in web builds.
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining("notes dropped"), {
      anchor: 110,
      transfers: 1,
      flagged: 1,
    })
    r.done()
  })

  it("two receives short by one amount: the receive whose amount matches is flagged, not the other", async () => {
    const r = await reconciling(0n)
    r.state.anchor = 110
    r.state.balance = 3n
    r.state.events = [
      transfer({ blockNumber: 103, amount: "3", txHash: "0xcredited" }),
      transfer({ blockNumber: 107, amount: "7", txHash: "0xdropped" }),
    ]
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).toHaveBeenCalledWith(["0xdropped"])
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: ["0xdropped"] }])
    r.done()
  })

  it("two receives of the same amount short by one: the chunk is reported and no row is flagged", async () => {
    const r = await reconciling(0n)
    r.state.anchor = 110
    r.state.balance = 5n
    r.state.events = [
      transfer({ blockNumber: 103, amount: "5", txHash: "0xfirst" }),
      transfer({ blockNumber: 107, amount: "5", txHash: "0xsecond" }),
    ]
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: [] }])
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining("notes dropped"), {
      anchor: 110,
      transfers: 2,
      flagged: 0,
    })
    r.done()
  })

  it("a send among several transfers is never attributed: its lost change has no event to size it", async () => {
    const r = await reconciling(20n) // notes of 15 and 5
    r.state.anchor = 110
    r.state.balance = 10n // sent 10 from the 15 note and lost the 5 change; the 5 receive landed
    r.state.events = [
      transfer({ blockNumber: 103, amount: "10", from: ME, to: OTHER, txHash: "0xsend" }),
      transfer({ blockNumber: 107, amount: "5", txHash: "0xreceive" }),
    ]
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: [] }])
    r.done()
  })

  it("a lone receive smaller than the shortfall is not flagged", async () => {
    const r = await reconciling(30n)
    r.state.anchor = 110
    r.state.balance = 0n // the 5 receive cannot account for a 35 shortfall
    r.state.events = [transfer({ blockNumber: 105, amount: "5", txHash: "0xreceive" })]
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: [] }])
    r.done()
  })

  it("without flagDroppedNotes nothing is reconciled", async () => {
    const r = await reconciling(0n, { flagDroppedNotes: false })
    r.state.anchor = 110
    r.state.events = [transfer({ blockNumber: 105, amount: "5" })]
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    expect(r.integrity).toEqual([])
    expect(r.warn).not.toHaveBeenCalled()
    r.done()
  })

  it("flags the sender's own transfer when its change note is gone", async () => {
    const r = await reconciling(50n)
    r.state.anchor = 110
    r.state.balance = 0n // sent 20, the 30 change never landed
    r.state.events = [transfer({ blockNumber: 105, amount: "20", from: ME, to: OTHER })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: ["0xtx105"] }])
    r.done()
  })

  it("a credited receive is silent", async () => {
    const r = await reconciling(0n)
    r.state.anchor = 110
    r.state.balance = 5n
    r.state.events = [transfer({ blockNumber: 105, amount: "5" })]
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    expect(r.integrity).toEqual([])
    expect(r.warn).not.toHaveBeenCalled()
    r.done()
  })

  it("a burn in the window is subtracted from the chain's own Withdraw events, not flagged", async () => {
    // The local withdrawal records stay empty: the burn was made from another device.
    const r = await reconciling(80n)
    r.state.anchor = 110
    r.state.balance = 20n // burned 50, received 5 minus a send of 15
    r.state.burns = [burn(105, 50n)]
    r.state.events = [
      transfer({ blockNumber: 103, amount: "5" }),
      transfer({ blockNumber: 107, amount: "15", from: ME, to: OTHER }),
    ]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    r.done()
  })

  it("a burn outside the window is not subtracted", async () => {
    const r = await reconciling(50n)
    r.state.anchor = 110
    r.state.balance = 50n // the burn at 95 is already in the baseline balance
    r.state.burns = [burn(95, 50n)]
    r.state.events = [transfer({ blockNumber: 105, amount: "5", txHash: "0xdropped" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: ["0xdropped"] }])
    r.done()
  })

  it("a deposit claim credit with no event is silent", async () => {
    const r = await reconciling(0n)
    r.state.anchor = 110
    r.state.balance = 30n
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    expect(r.warn).not.toHaveBeenCalled()
    r.done()
  })

  it("a balance drop with no event warns but flags nothing", async () => {
    const r = await reconciling(30n)
    r.state.anchor = 110
    r.state.balance = 0n
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    expect(r.warn).toHaveBeenCalledWith(expect.stringContaining("without transfer events"), {
      anchor: 110,
    })
    r.done()
  })

  it("a PXE rebuild resets the baseline instead of reading as a drop", async () => {
    const r = await reconciling(50n)
    r.state.anchor = 90
    r.state.balance = 0n
    r.state.events = [transfer({ blockNumber: 85, amount: "5" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    // Reconciliation resumes from the rebuilt anchor.
    r.state.anchor = 95
    r.state.events = [transfer({ blockNumber: 92, amount: "7", txHash: "0xafter" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([{ anchor: 95, txHashes: ["0xafter"] }])
    r.done()
  })

  it("a reorg that replaced the baseline block resets the baseline instead of flagging", async () => {
    const r = await reconciling(100n) // a 100-unit credit sits in block 100
    r.chain.reorgFrom(100) // the reorg removed it; the wallet catches up before the next pass
    r.state.anchor = 110
    r.state.balance = 5n // only a legitimate 5-unit receive is credited now
    r.state.events = [transfer({ blockNumber: 105, amount: "5" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    // Reconciliation resumes from the new baseline.
    r.state.anchor = 120
    r.state.events = [transfer({ blockNumber: 115, amount: "7", txHash: "0xafter" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([{ anchor: 120, txHashes: ["0xafter"] }])
    r.done()
  })

  it("a reorg observed at the baseline height replaces the baseline silently", async () => {
    const r = await reconciling(100n)
    r.chain.reorgFrom(100)
    r.state.balance = 0n // same height, other chain: the credit is gone
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    r.state.anchor = 110
    r.state.events = [transfer({ blockNumber: 105, amount: "5", txHash: "0xdropped" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([{ anchor: 110, txHashes: ["0xdropped"] }])
    r.done()
  })

  it("a source without anchor hashes or burns is never reconciled", async () => {
    const r = await reconciling(0n, { chainIdentity: false })
    r.state.anchor = 110
    r.state.events = [transfer({ blockNumber: 105, amount: "5" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    r.done()
  })

  it("events at or below the previous anchor are not counted again", async () => {
    const r = await reconciling(10n)
    r.state.anchor = 110
    r.state.balance = 15n
    r.state.events = [
      transfer({ blockNumber: 95, amount: "10" }), // already in the baseline balance
      transfer({ blockNumber: 105, amount: "5" }),
    ]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    r.done()
  })

  it("a chunk that stops short of the anchor is not reconciled", async () => {
    const r = await reconciling(0n)
    r.state.anchor = 20_000 // two chunks: the first ends at 10_035, below the anchor
    r.state.events = [transfer({ blockNumber: 15_000, amount: "5" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    expect(r.markNoteDropped).not.toHaveBeenCalled()
    r.done()
  })

  it("a failed flag write keeps the baseline so the next pass flags again", async () => {
    const r = await reconciling(0n)
    r.markNoteDropped.mockRejectedValueOnce(new Error("storage full"))
    r.state.anchor = 110
    r.state.events = [transfer({ blockNumber: 105, amount: "5", txHash: "0xdropped" })]
    await r.coordinator.tickNow()
    expect(r.integrity).toEqual([])
    await r.coordinator.tickNow()
    expect(r.markNoteDropped).toHaveBeenCalledTimes(2)
    expect(r.integrity).toHaveLength(1)
    r.done()
  })

  it("stop() forgets the baseline; the next start baselines again", async () => {
    const r = await reconciling(0n)
    r.coordinator.stop()
    r.state.anchor = 110
    r.state.events = [transfer({ blockNumber: 105, amount: "5" })]
    await r.coordinator.start(r.ctx)
    expect(r.integrity).toEqual([])
    r.done()
  })
})
