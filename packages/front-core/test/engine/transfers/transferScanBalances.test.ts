import { createPace } from "@obsidion/core/cadence"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { openDatabase } from "../../../src/engine/store/database"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryStore } from "../../../src/engine/store/store"
import {
  accountScanner,
  TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS,
} from "../../../src/engine/transfers/transferEvents"
import { createBalanceStore, selectEntry } from "../../../src/engine/balances/balances"
import {
  ANCHOR_STEP_MS,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type ScannedTransferEvent,
  type TokenService,
} from "@obsidion/sdk"
import { seededActivity } from "../../utils/transferFixture"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { fixed } from "../../../src/engine/runtime/service"
import { transferScan } from "../../../src/engine/transfers/transferScan"

const ME = "0x" + "aa".repeat(32)

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const stops: (() => void)[] = []

function harness(
  opts: {
    head?: () => number
    balance?: () => bigint
    others?: () => Record<string, bigint>
    /** The anchor a snapshot reads at, given the read's options; 100 when unset. */
    anchor?: (read?: { fresh?: boolean }) => number
    /** The boot settled, so a pass no longer holds the anchor. */
    settled?: boolean
    /** Polls wait for `changed()`, as in a test world, never for a timer. */
    signalled?: boolean
  } = {},
) {
  const writes: { scope: string; token: string; balance: bigint; anchor?: number }[] = []
  const listIncoming = vi.fn(async (): Promise<ScannedTransferEvent[]> => [])
  const readBalance = vi.fn(async () => opts.balance?.() ?? 0n)
  const readBalances = async () => ({ "0xtok": await readBalance(), ...opts.others?.() })
  const source = {
    headBlock: vi.fn(async () => opts.head?.() ?? 100),
    blockTimestampMs: async (b: number) => b * 1000,
    anchorBlock: vi.fn(async () => 100),
    listIncoming,
    readSnapshot: vi.fn(async (_from: number, _to: number, read?: { fresh?: boolean }) => ({
      events: await listIncoming(),
      balances: await readBalances(),
      anchorBlock: opts.anchor?.(read) ?? 100,
    })),
    readBalanceSnapshot: vi.fn(async () => ({ balances: await readBalances(), anchorBlock: 101 })),
    warm: vi.fn(),
  }
  const tags = { resolveL2: vi.fn(async (): Promise<null> => null) }
  const balanceStore = {
    write: vi.fn<
      (
        scope: string,
        token: string,
        balance: bigint,
        anchor?: number,
        readAt?: number,
        symbol?: string,
      ) => Promise<boolean>
    >(
      async (scope, token, balance, anchor) => (
        writes.push({ scope, token, balance, anchor }), true
      ),
    ),
  }
  const milestones = { mark: vi.fn() }
  const transfers = seededActivity()
  const scanner = accountScanner({
    now: () => Date.now(),
    source,
    db: transfers.db,
    transactionStore: transfers,
    tags,
    contacts: { findByL2Address: async () => null },
    token: { address: "0xtok", symbol: "DAI", decimals: 18 },
    balance: {
      store: balanceStore,
      scope: "net:me",
      tokenAddress: "0xtok",
    },
    milestones,
  })
  const ctx = { accountAddress: ME, accountTag: "me", networkId: "net" }
  const visible = memoryStore(true).readonly
  const pace = createPace({ signalled: opts.signalled })
  const scan = transferScan({
    wallet: fixed("wallet", { networkId: "net" } as ObsidionWallet),
    contractService: fixed("contractService", {} as ContractService),
    account: fixed("account", { getAddress: () => ME } as unknown as ObsidionAccount),
    token: fixed("token", {} as TokenService),
    tag: () => "me",
    visible,
    scanner: () => scanner,
    now: () => Date.now(),
  })
  const runtime = startRuntime([scan.task], {
    db: openDatabase(memoryBackend()),
    milestones: { after: async () => true, reached: () => opts.settled ?? false },
    visible,
    pace,
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  const wake = () => runtime.wake(scan.task)
  const stop = () => {
    runtime.stop()
    scan.dispose()
  }
  stops.push(stop)
  return {
    /** Settles once the runtime's first pass ends. */
    start: wake,
    wake,
    refresh: () => scan.refresh(),
    refreshBalance: () => scan.refreshBalance(),
    /** The chain moved: every poll's wait ends. */
    changed: () => pace.wake(),
    stop,
    milestones,
    scanner,
    ctx,
    writes,
    listIncoming,
    readBalance,
    source,
    tags,
    balanceStore,
  }
}

/** Backs the harness's balance writes with a real store, and returns its entry for a token. */
function storedBalances(h: ReturnType<typeof harness>) {
  const storage = createBalanceStore({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  const write = h.balanceStore.write.getMockImplementation()!
  h.balanceStore.write.mockImplementation(async (...args) => {
    await write(...args)
    return storage.write(...args)
  })
  return (token: string) => selectEntry(storage.view.get(), "net:me", token)
}

describe("the account's scan: balances and boot milestones", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
    vi.useRealTimers()
  })

  it("reads the balance on the synced tick and writes it with the anchor; UI never fetches", async () => {
    const h = harness({ balance: () => 42n })
    await h.start()
    expect(h.readBalance).toHaveBeenCalledTimes(1)
    expect(h.writes).toEqual([{ scope: "net:me", token: "0xtok", balance: 42n, anchor: 100 }])
    h.stop()
  })

  it("a refresh runs a pass through the running scan", async () => {
    const h = harness()
    await h.start()
    await h.refresh()
    expect(h.readBalance).toHaveBeenCalledTimes(2)
    h.stop()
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
    const storage = createBalanceStore({ db: openDatabase(memoryBackend()), now: () => Date.now() })
    h.balanceStore.write.mockImplementation(storage.write)
    const stored = () => selectEntry(storage.view.get(), "net:me", "0xtok")?.atomic
    const started = h.start()
    await entered.promise
    // A cursorless first pass is a catch-up, so its read gets the longer bound.
    await vi.advanceTimersByTimeAsync(TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS + 1)
    await started
    await h.wake()
    expect(stored()).toBe(20n)
    late.resolve(100n)
    await vi.advanceTimersByTimeAsync(0)
    expect(stored()).toBe(20n)
    expect(h.balanceStore.write).toHaveBeenCalledTimes(1)
    h.stop()
  })

  it("does not publish an in-flight snapshot after stop", async () => {
    const h = harness()
    const late = deferred<bigint>()
    const entered = deferred<void>()
    h.readBalance.mockImplementationOnce(() => {
      entered.resolve()
      return late.promise
    })
    const started = h.start()
    await entered.promise
    h.stop()
    late.resolve(100n)
    await started
    expect(h.writes).toEqual([])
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
    await h.start()
    expect(h.writes).toEqual([{ scope: "net:me", token: "0xtok", balance: 7n, anchor: 100 }])
    h.stop()
  })

  it("uses the snapshot anchor rather than the pre-sync anchor", async () => {
    const h = harness()
    h.source.anchorBlock.mockResolvedValue(90)
    await h.start()
    expect(h.writes[0].anchor).toBe(100)
    h.stop()
  })

  it("forces a shared full pass when refresh arrives during the head read", async () => {
    const h = harness()
    const head = deferred<number>()
    const entered = deferred<void>()
    h.source.headBlock.mockImplementationOnce(() => {
      entered.resolve()
      return head.promise
    })
    const started = h.start()
    await entered.promise
    const first = h.refresh()
    const second = h.refresh()
    head.resolve(100)
    await Promise.all([started, first, second])
    expect(h.source.readSnapshot).toHaveBeenCalledTimes(2)
    expect(h.writes).toHaveLength(2)
    h.stop()
  })

  it("marks the first balance on its first published balance only", async () => {
    const h = harness({ balance: () => 5n })
    h.source.headBlock.mockRejectedValueOnce(new Error("node down"))
    await h.start()
    expect(h.writes).toEqual([])
    expect(h.milestones.mark).not.toHaveBeenCalledWith("firstBalance")
    await h.wake()
    expect(h.writes).toHaveLength(1)
    expect(h.milestones.mark).toHaveBeenCalledWith("firstBalance")
    h.stop()
  })

  it("fails the pass when marking the first balance throws", async () => {
    const h = harness({ balance: () => 5n })
    h.milestones.mark.mockImplementation(() => {
      throw new Error("mark failed")
    })
    expect((await h.scanner.pass(h.ctx)).complete).toBe(false)
    h.stop()
  })

  it("marks the history at head only on a pass that read up to head", async () => {
    const h = harness()
    h.source.readSnapshot.mockRejectedValueOnce(
      new Error("PXE anchor changed during wallet snapshot; retry the read"),
    )
    await h.start()
    expect(h.milestones.mark).not.toHaveBeenCalledWith("historyAtHead")

    // PXE behind head: the balance publishes, the history does not count as read.
    h.source.readSnapshot.mockResolvedValueOnce({
      events: [],
      balances: { "0xtok": 0n },
      anchorBlock: 60,
    })
    await h.wake()
    expect(h.milestones.mark).toHaveBeenCalledWith("firstBalance")
    expect(h.milestones.mark).not.toHaveBeenCalledWith("historyAtHead")

    await h.wake()
    expect(h.milestones.mark).toHaveBeenCalledWith("historyAtHead")
    h.stop()
  })

  it("writes every token the snapshot read at its anchor, Main's first and named", async () => {
    const h = harness({ balance: () => 42n, others: () => ({ "0xsav": 7n }) })
    const stored = storedBalances(h)
    await h.start()
    expect(h.writes).toEqual([
      { scope: "net:me", token: "0xtok", balance: 42n, anchor: 100 },
      { scope: "net:me", token: "0xsav", balance: 7n, anchor: 100 },
    ])
    await h.refreshBalance()
    expect(h.writes.slice(-2)).toEqual([
      { scope: "net:me", token: "0xtok", balance: 42n, anchor: 101 },
      { scope: "net:me", token: "0xsav", balance: 7n, anchor: 101 },
    ])
    // Only Main's read is named: a named share count would be a second candidate at boot.
    expect(stored("0xtok")).toMatchObject({ atomic: 42n, anchor: 101, symbol: "DAI" })
    expect(stored("0xsav")).toMatchObject({ atomic: 7n, anchor: 101 })
    expect(stored("0xsav")).not.toHaveProperty("symbol")
    h.stop()
  })

  it("refreshBalance reads the balance alone and writes it with its anchor", async () => {
    let balance = 5n
    const h = harness({ balance: () => balance })
    await h.start()
    balance = 9n
    await h.refreshBalance()
    expect(h.source.readSnapshot).toHaveBeenCalledTimes(1)
    expect(h.writes.at(-1)).toEqual({ scope: "net:me", token: "0xtok", balance: 9n, anchor: 101 })
    h.stop()
  })

  it("warms the payment's contracts after a pass, and after a balance read", async () => {
    const h = harness({ balance: () => 5n })
    const log: string[] = []
    h.source.readSnapshot.mockImplementation(async () => {
      log.push("pass")
      return { events: [], balances: { "0xtok": 5n }, anchorBlock: 100 }
    })
    h.source.readBalanceSnapshot.mockImplementation(async () => {
      log.push("balance")
      return { balances: { "0xtok": 5n }, anchorBlock: 101 }
    })
    h.source.warm.mockImplementation(() => void log.push("warm"))
    await h.start()
    await h.refreshBalance()
    expect(log).toEqual(["pass", "warm", "balance", "warm"])
    h.stop()
  })

  it("leaves the warm-up to a pass still running when a balance read ends, though it stops short", async () => {
    const h = harness({ balance: () => 5n })
    await h.start()
    const log: string[] = []
    let release: (() => void) | undefined
    h.source.readSnapshot.mockImplementation(async () => {
      log.push("pass")
      await new Promise<void>((resolve) => (release = resolve))
      return { events: [], balances: { "0xtok": 5n }, anchorBlock: 99 }
    })
    h.source.readBalanceSnapshot.mockImplementation(async () => {
      log.push("balance")
      return { balances: { "0xtok": 5n }, anchorBlock: 100 }
    })
    h.source.warm.mockImplementation(() => void log.push("warm"))
    const passing = h.scanner.pass(h.ctx, { full: true })
    while (!release) await vi.advanceTimersByTimeAsync(0)
    await h.refreshBalance()
    release()
    await passing
    expect(log).toEqual(["pass", "balance", "warm"])
    h.stop()
  })

  it("reads a block the anchor step held back once its read falls due, where polls wait for a change", async () => {
    let head = 100
    let anchor = 100
    const h = harness({
      head: () => head,
      // Only a fresh read moves the anchor, to head, as the wallet's advance does.
      anchor: (read) => (read?.fresh ? (anchor = head) : anchor),
      signalled: true,
      settled: true,
    })
    await h.start()
    head = 102
    h.changed()
    await vi.advanceTimersByTimeAsync(ANCHOR_STEP_MS - 1)
    expect(h.writes.map((w) => w.anchor)).toEqual([100])
    await vi.advanceTimersByTimeAsync(1)
    expect(h.writes.map((w) => w.anchor)).toEqual([100, 102])
  })

  it("keeps the 5 s cadence while a registry outage holds a row past a held-back read's due time", async () => {
    let head = 100
    const h = harness({ head: () => head, anchor: () => head })
    await h.start()
    await vi.advanceTimersByTimeAsync(40_000)
    head = 101
    h.listIncoming.mockResolvedValue([
      {
        txHash: "0x" + "01".repeat(32),
        from: "0x" + "bb".repeat(32),
        to: ME,
        amount: "5",
        blockNumber: 101,
        senderTag: "alice",
      },
    ])
    h.tags.resolveL2.mockRejectedValue(new Error("registry down"))
    const before = h.source.readSnapshot.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.source.readSnapshot.mock.calls.length - before).toBeLessThanOrEqual(3)
  })

  it("refreshBalance coalesces a burst into one read in flight plus one trailing", async () => {
    const h = harness({ balance: () => 4n })
    await h.start()
    await Promise.all([1, 2, 3, 4].map(() => h.refreshBalance()))
    expect(h.source.readBalanceSnapshot).toHaveBeenCalledTimes(2)
    h.stop()
  })

  it("refreshBalance falls back to a full pass when its read fails", async () => {
    const h = harness({ balance: () => 3n })
    await h.start()
    h.source.readBalanceSnapshot.mockRejectedValueOnce(new Error("PXE anchor changed"))
    await h.refreshBalance()
    expect(h.source.readBalanceSnapshot).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(h.source.readSnapshot).toHaveBeenCalledTimes(2))
    h.stop()
  })

  // A recovering device's passes run for tens of seconds; a claimed deposit shows without them.
  it("refreshBalance never waits behind a pass in flight", async () => {
    let balance = 0n
    const h = harness({ balance: () => balance })
    await h.start()
    const late = deferred<bigint>()
    const entered = deferred<void>()
    h.readBalance.mockImplementationOnce(() => {
      entered.resolve()
      return late.promise
    })
    const pass = h.wake()
    await entered.promise
    balance = 9n

    await h.refreshBalance()
    expect(h.writes.at(-1)).toMatchObject({ balance: 9n, anchor: 101 })
    late.resolve(9n)
    await pass
    h.stop()
  })
})
