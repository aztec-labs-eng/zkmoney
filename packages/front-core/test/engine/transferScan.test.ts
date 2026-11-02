// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type {
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
  WalletBalanceRead,
} from "@obsidion/sdk"
import type { TransferScanContext } from "../../src/core/services/transactions/TransferEventScanner"
import { createCatchUp } from "../../src/engine/catchUp"
import { createMilestones } from "../../src/engine/milestones"
import { fixed, valueOf } from "../../src/engine/resource"
import { startRuntime, type Runtime } from "../../src/engine/runtime"
import {
  PREVIOUS_ACCOUNT_CHECK_MS,
  PREVIOUS_ACCOUNT_SCAN_MS,
  previousAccountCheck,
  previousAccountScan,
  savingsLookup,
  transferScan,
  SAVINGS_LOOKUP_RETRY_MS,
} from "../../src/engine/transferScan"
import { later, onceSteps, periodicSteps, sessions, table } from "./taskTable"

const TOKEN = { address: "0xmain", symbol: "USD", decimals: 18 }
const reader = (read: () => Promise<bigint>) => ({ readBalanceAssumingSynced: read })
const flush = () => vi.advanceTimersByTimeAsync(0)
const mainToken = () =>
  ({ metadata: TOKEN, ...reader(async () => 100n) } as unknown as TokenService)
const ME = { getAddress: () => "0xme" } as unknown as ObsidionAccount

describe("transferScan task", () => {
  const ends: (() => void)[] = []
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    for (const end of ends.splice(0)) end()
    vi.useRealTimers()
  })

  function start(opts: { lookupFails?: number; incomplete?: boolean; tag?: string } = {}) {
    const events: string[] = []
    const contexts: TransferScanContext[] = []
    let readBalances!: () => Promise<WalletBalanceRead>
    let { lookupFails = Infinity } = opts
    const shares = vi.fn(async () => 7n)
    const lookups = vi.fn()
    const readBalanceCoalesced = vi.fn(async () => true)
    const token = later<TokenService>("token")
    const account = later<ObsidionAccount>("account")
    const wallet = fixed("wallet", { networkId: "net" } as ObsidionWallet)
    const h = sessions(startRuntime)
    const scan = transferScan({
      wallet,
      account: account.resource,
      token: token.resource,
      contractService: fixed("contractService", {} as ContractService),
      tag: () => opts.tag,
      endpointScope: () => "edge",
      visible: h.visible.readonly,
      coordinator: (_ready, read) => {
        events.push("built")
        readBalances = read
        return {
          pass: async (context, { full }) => {
            contexts.push(context)
            events.push(full ? "full" : "pass")
            return !opts.incomplete
          },
          attach: () => () => {},
          readBalanceCoalesced,
        }
      },
    })
    const lookup = async () => {
      lookups()
      if (lookupFails-- > 0) throw new Error("no deployment")
      return { tokenService: { tokenAddress: "0xshares", ...reader(shares) } }
    }
    h.tasks.push(scan.task, savingsLookup({ wallet, account: account.resource, lookup, scan }))
    ends.push(h.end, scan.dispose)
    const read = () => readBalances()
    return { h, token, account, events, contexts, shares, lookups, readBalanceCoalesced, read }
  }

  it("scans once Main's token is ready: every 5 s while visible, paused while hidden", async () => {
    const t = start()
    t.account.ready(ME)
    await table(
      periodicSteps(t.h, () => t.token.ready(mainToken()), 5_000),
      () => t.events.filter((e) => e !== "built").length,
    )
    // Started, given its token, shown and restarted: full passes.
    expect(t.events).toEqual(["built", "full", "pass", "full", "full"])
    expect(t.contexts[0]).toEqual({
      accountAddress: "0xme",
      accountTag: "0xme",
      networkId: "net",
      endpointScope: "edge",
    })
  })

  it("builds a coordinator per value of Main's token, and names the account by its tag", async () => {
    const t = start({ tag: "me" })
    t.account.ready(ME)
    t.h.start()
    t.token.ready(mainToken())
    await flush()
    t.token.ready(mainToken())
    await flush()
    expect(t.events).toEqual(["built", "full", "built", "full"])
    expect(t.contexts[0]?.accountTag).toBe("me")
  })

  it("backs off from 10 s while passes stay incomplete", async () => {
    const t = start({ incomplete: true })
    t.account.ready(ME)
    t.token.ready(mainToken())
    t.h.start()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(t.events).toEqual(["built", "full"])
    await vi.advanceTimersByTimeAsync(20_001)
    expect(t.events).toEqual(["built", "full", "pass", "pass"])
  })

  it("looks Savings up once per session, after the first balance, once the account is ready", async () => {
    const t = start({ lookupFails: 0 })
    t.token.ready(mainToken())
    await table(
      onceSteps(t.h, () => t.account.ready(ME)),
      () => t.lookups.mock.calls.length,
    )
  })

  it("retries the Savings lookup, then reads its shares beside Main's, which survive a failed read", async () => {
    const t = start({ lookupFails: 1 })
    t.account.ready(ME)
    t.token.ready(mainToken())
    t.h.start()
    const balances = async () => (await t.read()).balances
    await flush()
    await expect(balances()).resolves.toEqual({ [TOKEN.address]: 100n })
    await vi.advanceTimersByTimeAsync(SAVINGS_LOOKUP_RETRY_MS)
    // The balances alone, through the scan's coordinator.
    expect(t.readBalanceCoalesced).toHaveBeenCalledTimes(1)
    await expect(balances()).resolves.toEqual({ [TOKEN.address]: 100n, "0xshares": 7n })
    t.shares.mockRejectedValueOnce(new Error("unreadable"))
    await expect(balances()).resolves.toEqual({ [TOKEN.address]: 100n })
  })

  it("stamps each balance with when its own read resolved", async () => {
    const t = start({ lookupFails: 0 })
    t.account.ready(ME)
    t.token.ready(mainToken())
    t.h.start()
    await flush()
    t.shares.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r(7n), 50)))
    const pending = t.read()
    await vi.advanceTimersByTimeAsync(50)
    const { readAt = {} } = await pending
    expect(readAt["0xshares"]! - readAt[TOKEN.address]!).toBe(50)
  })
})

describe("previousAccountScan task", () => {
  const ends: (() => void)[] = []
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    for (const end of ends.splice(0)) end()
    vi.useRealTimers()
  })

  function start(
    previous: () => string | undefined | Promise<string | undefined>,
    milestones?: Parameters<typeof sessions>[1],
  ) {
    const passes: [string, string | undefined, boolean | undefined][] = []
    const built: string[] = []
    const complete = { next: true }
    const token = later<TokenService>("token")
    const h = sessions(startRuntime, milestones)
    h.tasks.push(
      previousAccountScan({
        wallet: fixed("wallet", { networkId: "net" } as ObsidionWallet),
        account: fixed("account", ME),
        token: token.resource,
        contractService: fixed("contractService", {} as ContractService),
        previousAccount: async () => previous(),
        tag: () => "me",
        scanner: (_ready, address) => {
          built.push(address)
          return {
            pass: async (context: TransferScanContext, opts) => {
              passes.push([context.accountAddress, context.ownAccount, opts?.full])
              return complete.next
            },
          }
        },
      }),
    )
    ends.push(h.end)
    h.start()
    token.ready(mainToken())
    /** Hides the page for `ms`, then shows it. */
    const away = async (ms: number) => {
      h.hide()
      await vi.advanceTimersByTimeAsync(ms)
      h.show()
      await flush()
    }
    return { passes, built, away, complete, token }
  }

  it("does nothing while the wallet has no previous account", async () => {
    const { passes, built } = start(() => undefined)
    await vi.advanceTimersByTimeAsync(PREVIOUS_ACCOUNT_SCAN_MS)
    expect([passes, built]).toEqual([[], []])
  })

  it("waits for the balance, both replays and the account's own history, as every history reader", async () => {
    const milestones = createMilestones({ catchUp: createCatchUp() })
    ends.push(() => milestones.stop())
    const { passes } = start(() => "0xprev", milestones)
    milestones.mark("historyAtHead")
    await flush()
    expect(passes).toHaveLength(0)
    // With no boot sync open, the first balance also reaches `movesReplayed`.
    milestones.mark("firstBalance")
    await flush()
    expect(passes).toHaveLength(0)
    milestones.mark("depositsReplayed")
    await flush()
    expect(passes).toHaveLength(1)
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

  it("scans again at once over a replaced token, with a scanner built on it", async () => {
    const { passes, built, token } = start(() => "0xprev")
    await flush()
    token.ready(mainToken())
    await flush()
    expect(built).toEqual(["0xprev", "0xprev"])
    expect(passes).toHaveLength(2)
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

describe("previousAccountCheck task", () => {
  const ends: (() => void)[] = []
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    for (const end of ends.splice(0)) end()
    vi.useRealTimers()
  })

  function start(milestones?: Parameters<typeof sessions>[1]) {
    const checks: ObsidionAccount[] = []
    const complete = { next: true as boolean | Error }
    const account = later<ObsidionAccount>("account")
    let runtime: Runtime | undefined
    const h = sessions((tasks, deps) => (runtime = startRuntime(tasks, deps)), milestones)
    const check = previousAccountCheck({
      wallet: fixed("wallet", {} as ObsidionWallet),
      account: account.resource,
      check: async () => {
        checks.push(valueOf(account.resource)!)
        if (complete.next instanceof Error) throw complete.next
        return complete.next
      },
    })
    h.tasks.push(check.task)
    ends.push(h.end)
    h.start()
    account.ready(ME)
    const away = async (ms: number) => {
      h.hide()
      await vi.advanceTimersByTimeAsync(ms)
      h.show()
      await flush()
    }
    const now = async () => {
      check.due()
      await runtime!.wake(check.task)
    }
    return { checks, complete, away, now, account }
  }

  it("checks once the session starts, then once a day", async () => {
    const { checks } = start()
    await flush()
    expect(checks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(PREVIOUS_ACCOUNT_CHECK_MS - 1)
    expect(checks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(checks).toHaveLength(2)
  })

  it("waits for the balance, both replays and the account's own history, as every history reader", async () => {
    const milestones = createMilestones({ catchUp: createCatchUp() })
    ends.push(() => milestones.stop())
    const { checks } = start(milestones)
    milestones.mark("historyAtHead")
    milestones.mark("firstBalance")
    await flush()
    expect(checks).toHaveLength(0)
    milestones.mark("depositsReplayed")
    await flush()
    expect(checks).toHaveLength(1)
  })

  it("skips a show within a day of its last complete check", async () => {
    const { checks, away } = start()
    await flush()
    await away(60 * 60_000)
    expect(checks).toHaveLength(1)
  })

  it("retries an incomplete or failed check after a minute, then doubles the wait", async () => {
    const { checks, complete, away } = start()
    complete.next = false
    await flush()
    expect(checks).toHaveLength(1)
    complete.next = new Error("rpc down")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(checks).toHaveLength(2)
    complete.next = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(checks).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(checks).toHaveLength(3)
    await away(1_000)
    expect(checks).toHaveLength(3)
  })

  it("checks now when asked, however recent its last check", async () => {
    const { checks, now } = start()
    await flush()
    await now()
    expect(checks).toHaveLength(2)
  })

  it("checks again at once for a new account", async () => {
    const { checks, account } = start()
    await flush()
    const next = { getAddress: () => "0xnext" } as unknown as ObsidionAccount
    account.ready(next)
    await flush()
    expect(checks).toEqual([ME, next])
  })
})
