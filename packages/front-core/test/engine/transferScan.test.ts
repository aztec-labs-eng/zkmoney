import { memoryBackend } from "../../src/engine/memoryBackend"
import { openDatabase } from "../../src/engine/database"
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WalletBalanceRead } from "@obsidion/sdk"
import { startRuntime, type Runtime } from "../../src/engine/runtime"
import { memoryStore } from "../../src/engine/store"
import type { TransferScanContext } from "../../src/core/services/transactions/TransferEventScanner"
import {
  createSavingsLookup,
  createTransferScan,
  PREVIOUS_ACCOUNT_SCAN_MS,
  previousAccountScanTask,
  SAVINGS_LOOKUP_RETRY_MS,
} from "../../src/engine/transferScan"

const TOKEN = { address: "0xmain", symbol: "USD", decimals: 18 }
const reader = (read: () => Promise<bigint>) => ({ readBalanceAssumingSynced: read })
const flush = () => vi.advanceTimersByTimeAsync(0)

describe("transferScan task", () => {
  let runtime: Runtime | undefined
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    runtime?.stop()
    vi.useRealTimers()
  })

  function start(
    opts: {
      tokenFails?: number
      lookupFails?: number
      incomplete?: boolean
      token?: () => Promise<typeof TOKEN>
    } = {},
  ) {
    const visible = memoryStore(true)
    const events: string[] = []
    let readBalances!: () => Promise<WalletBalanceRead>
    let { tokenFails = 0, lookupFails = Infinity } = opts
    const shares = vi.fn(async () => 7n)
    const refreshBalance = vi.fn(async () => {})
    const scan = createTransferScan({
      context: { accountAddress: "0xme", accountTag: "me", networkId: "net" },
      token:
        opts.token ??
        (async () => {
          if (tokenFails-- > 0) throw new Error("node down")
          return TOKEN
        }),
      main: reader(async () => 100n),
      coordinator: (_token, read) => {
        events.push("built")
        readBalances = read
        return {
          pass: async (_context, { full }) => (
            events.push(full ? "full" : "pass"), !opts.incomplete
          ),
          attach: () => () => {},
        }
      },
    })
    const lookup = async () => {
      if (lookupFails-- > 0) throw new Error("no deployment")
      return { tokenAddress: "0xshares", ...reader(shares) }
    }
    runtime = startRuntime([scan.task, createSavingsLookup({ lookup, scan, refreshBalance })], {
      db: openDatabase(memoryBackend()),
      whenReady: async () => {},
      visible: visible.readonly,
    })
    return { visible, events, shares, refreshBalance, read: () => readBalances() }
  }

  it("runs a full pass at start and on show, a scheduled one every 5 s while visible", async () => {
    const { visible, events } = start()
    await vi.advanceTimersByTimeAsync(5_000)
    visible.set(false)
    await vi.advanceTimersByTimeAsync(60_000)
    visible.set(true)
    await flush()
    expect(events).toEqual(["built", "full", "pass", "full"])
  })

  it("backs off from 10 s while passes stay incomplete", async () => {
    const { events } = start({ incomplete: true })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(events).toEqual(["built", "full"])
    await vi.advanceTimersByTimeAsync(20_001)
    expect(events).toEqual(["built", "full", "pass", "pass"])
  })

  it("retries a build whose token read failed", async () => {
    const { events } = start({ tokenFails: 1 })
    await flush()
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(events).toEqual(["built", "pass"])
  })

  it("builds only once Main's token is read, however long that waits", async () => {
    let open = () => {}
    const token = () => new Promise<typeof TOKEN>((resolve) => (open = () => resolve(TOKEN)))
    const { events } = start({ token })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(events).toEqual([])
    open()
    await flush()
    expect(events).toEqual(["built", "full"])
  })

  it("retries the Savings lookup, then reads its shares beside Main's, which survive a failed read", async () => {
    const { shares, refreshBalance, read } = start({ lookupFails: 1 })
    const balances = async () => (await read()).balances
    await flush()
    await expect(balances()).resolves.toEqual({ [TOKEN.address]: 100n })
    await vi.advanceTimersByTimeAsync(SAVINGS_LOOKUP_RETRY_MS)
    expect(refreshBalance).toHaveBeenCalledTimes(1)
    await expect(balances()).resolves.toEqual({ [TOKEN.address]: 100n, "0xshares": 7n })
    shares.mockRejectedValueOnce(new Error("unreadable"))
    await expect(balances()).resolves.toEqual({ [TOKEN.address]: 100n })
  })

  it("stamps each balance with when its own read resolved", async () => {
    const { shares, read } = start({ lookupFails: 0 })
    await flush()
    shares.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r(7n), 50)))
    const pending = read()
    await vi.advanceTimersByTimeAsync(50)
    const { readAt = {} } = await pending
    expect(readAt["0xshares"]! - readAt[TOKEN.address]!).toBe(50)
  })
})

describe("previousAccountScan task", () => {
  let runtime: Runtime | undefined
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    runtime?.stop()
    vi.useRealTimers()
  })

  function start(previous: () => string | undefined | Promise<string | undefined>) {
    const passes: [string, string | undefined, boolean | undefined][] = []
    const built: string[] = []
    const visible = memoryStore(true)
    const complete = { next: true }
    const task = previousAccountScanTask({
      previousAccount: async () => previous(),
      context: { accountAddress: "0xme", accountTag: "me", networkId: "net" },
      scanner: async (address) => {
        built.push(address)
        return {
          pass: async (context: TransferScanContext, opts) => {
            passes.push([context.accountAddress, context.ownAccount, opts?.full])
            return complete.next
          },
        }
      },
    })
    runtime = startRuntime([task], {
      db: openDatabase(memoryBackend()),
      whenReady: async () => {},
      visible,
    })
    /** Hides the page for `ms`, then shows it. */
    const away = async (ms: number) => {
      visible.set(false)
      await vi.advanceTimersByTimeAsync(ms)
      visible.set(true)
      await flush()
    }
    return { passes, built, away, complete }
  }

  it("does nothing while the wallet has no previous account", async () => {
    const { passes, built } = start(() => undefined)
    await vi.advanceTimersByTimeAsync(PREVIOUS_ACCOUNT_SCAN_MS)
    expect([passes, built]).toEqual([[], []])
  })

  it("scans the previous account with the session's as its own, building one scanner each", async () => {
    const found: string[] = []
    const { passes, built } = start(() => found[0])
    await flush()
    found.push("0xprev")
    await vi.advanceTimersByTimeAsync(2 * PREVIOUS_ACCOUNT_SCAN_MS)
    expect(built).toEqual(["0xprev"])
    expect(passes).toEqual([
      ["0xprev", "0xme", false],
      ["0xprev", "0xme", false],
    ])
  })

  it("skips a show sooner than the cadence after its last pass, but not after a failed one", async () => {
    const { passes, away, complete } = start(() => "0xprev")
    await flush()
    expect(passes).toHaveLength(1)

    await away(60_000)
    expect(passes).toHaveLength(1)
    await away(PREVIOUS_ACCOUNT_SCAN_MS)
    expect(passes).toEqual([
      ["0xprev", "0xme", true],
      ["0xprev", "0xme", true],
    ])

    complete.next = false
    await vi.advanceTimersByTimeAsync(PREVIOUS_ACCOUNT_SCAN_MS)
    expect(passes).toHaveLength(3)
    complete.next = true
    await away(1_000)
    expect(passes).toHaveLength(4)
  })

  it("retries an answer a session change cut short after a minute, not the cadence", async () => {
    let calls = 0
    const { passes } = start(async () => {
      if (calls++ === 0) throw new Error("the session changed")
      return "0xprev"
    })
    await flush()
    expect(passes).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(passes).toHaveLength(1)
  })
})
