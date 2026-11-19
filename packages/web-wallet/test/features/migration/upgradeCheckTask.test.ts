// @vitest-environment node
// The upgrade check's Tasks over a session's real stores, the probe's load faked at the remote.
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createBalanceStore,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  readyOf,
  startRuntime,
  WalletError,
  type Service,
  type ServiceState,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { claimVerdictNow, upgradeVerdict } from "../../../src/features/actionGate"
import { ManifestUnavailableError } from "../../../src/features/migration/freezeWatch"
import type { HistoricResidualSummary } from "../../../src/features/migration/historicResiduals"
import {
  markOldHoldingsRead,
  oldHoldingsRead,
  oldVersionScope,
  setOldVersionDestinations,
  writeOldHoldings,
} from "../../../src/features/migration/oldVersionBalance"
import type { OldVersionAsk, OldVersionRead } from "../../../src/features/migration/oldVersionReads"
import type { ResidualScan } from "../../../src/features/migration/residualProbe"
import {
  CHECK_RUN_MS,
  LOCK_READ_MS,
  NOTHING_READ,
  PROBE_READ_MS,
  QUOTE_READ_MS,
  REGISTRATION_READ_MS,
  upgradeChecking,
  type UpgradeReads,
} from "../../../src/features/migration/upgradeCheck"
import {
  acquireUpgradeLock,
  checkUpgradeLock,
  markCreatedHere,
  releaseUpgradeLock,
  upgradeLock,
  upgradeLockNow,
} from "../../../src/features/migration/upgradeLock"
import { NO_RUN, readNothing } from "../../../src/features/migration/upgradeState"
import { closeSession, namespaceOf, type Session } from "../../../src/session/session"
import { openTestSession, sessionPage } from "../../support/session"

const ACCOUNT = "0xabc"
const OTHER = "0xdef"
const current = { portal: "0x" + "aa".repeat(20) } as OxideEnvTuple
const scan = (probeIncomplete = false) =>
  ({
    current,
    historic: [],
    residuals: probeIncomplete ? [{ incomplete: true }] : [],
    destinations: new Map(),
    pendingWithdrawals: 0,
    chainTimeUnknown: false,
  } as unknown as ResidualScan)
const never = () => new Promise<ResidualScan>(() => {})
/** The mount's facts once it read the saved runs and found nothing of its own. */
const SETTLED = { ...NO_RUN, recordChecked: true }
/** The same, on the metadata flow. */
const FLOW = { ...SETTLED, metadataFlow: true }
const flowCurrent = { ...current, accountMetadataRegistry: "0x" + "56".repeat(20) }
/** A frozen old version holding `balance`. */
const old = (byte: string, over: Partial<HistoricResidualSummary> = {}) =>
  ({
    tuple: { portal: "0x" + byte.repeat(20), l2Token: "0x" + byte.repeat(32) },
    balance: 10n,
    frozen: true,
    incomplete: false,
    sweptDeposits: 0,
    waitingDeposits: 0,
    awaitingFreeze: false,
    awaitingFeature: false,
    ...over,
  } as unknown as HistoricResidualSummary)
/** A scan on the metadata flow. */
const onFlow = (residuals: HistoricResidualSummary[], destinations = new Map()) =>
  ({
    current: flowCurrent,
    historic: residuals.map((r) => r.tuple),
    residuals,
    destinations,
    pendingWithdrawals: 0,
    chainTimeUnknown: false,
  } as unknown as ResidualScan)
/** An old version's read: it holds `movable`, all of which a run moves. */
const quoted = (movable: bigint): OldVersionRead => ({
  held: { amount: movable, anchor: 1 },
  unread: false,
  quote: { movable, stranded: 0n, waiting: 0n },
  quoteFailed: false,
})
const hung = <T>() => new Promise<T>(() => {})
/** An account Service that goes down and comes back with the same account. */
function toggled() {
  const value = { getAddress: () => ({ toString: () => ACCOUNT }) } as unknown as ObsidionAccount
  const state = memoryStore<ServiceState<ObsidionAccount>>({ status: "ready", value })
  const service: Service<ObsidionAccount> = {
    ...state.readonly,
    name: "account",
    ready: (signal) => readyOf(state.readonly, "account", signal),
    retry() {},
    close() {},
  }
  return {
    service,
    down: () => state.set({ status: "pending" }),
    up: () => state.set({ status: "ready", value }),
  }
}

const stops: (() => void)[] = []
beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  closeSession()
  vi.useRealTimers()
})
const flush = () => vi.advanceTimersByTimeAsync(0)

/** The check's stores and Tasks on a runtime over `session`'s stores; `load` answers each probe. */
function boot(
  load: (signal: AbortSignal) => Promise<ResidualScan>,
  over: {
    session?: Session
    read?: (account: string) => Promise<void>
    release?: (account: string) => Promise<void>
    /** Each old version's read; by default one that never answers. */
    quote?: (ask: OldVersionAsk) => Promise<OldVersionRead>
    /** The registration check; by default the record needs no update. */
    registration?: () => Promise<boolean>
    sharePrice?: () => Promise<bigint>
    account?: Service<ObsidionAccount>
    writeHoldings?: UpgradeReads["writeHoldings"]
  } = {},
) {
  const session = over.session ?? openTestSession()
  const { config } = session.page
  const handle = memoryStore<string | undefined>("taga")
  const signals: AbortSignal[] = []
  const quotes: OldVersionAsk[] = []
  const registrations: AbortSignal[] = []
  const progress: number[] = []
  const marked: ResidualScan[] = []
  const balances = createBalanceStore({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  const { checks, run, status, tasks } = upgradeChecking({
    wallet: fixed("wallet", {} as ObsidionWallet),
    account:
      over.account ??
      fixed("account", {
        getAddress: () => ({ toString: () => ACCOUNT }),
      } as unknown as ObsidionAccount),
    handle,
    probe: session.page.query<[string | undefined], ResidualScan>("residualProbe", {
      load: (_handle, signal) => {
        signals.push(signal)
        return load(signal)
      },
    }),
    quote: session.page.query<[OldVersionAsk], OldVersionRead>("oldVersionQuote", {
      load: (ask) => {
        quotes.push(ask)
        return (over.quote ?? hung)(ask)
      },
    }),
    registration: session.page.query<[string | undefined, OxideEnvTuple], boolean>(
      "registrationNeeded",
      {
        load: (_handle, _current, signal) => {
          registrations.push(signal)
          return (over.registration ?? (async () => false))()
        },
      },
    ),
    sharePrice: over.sharePrice ?? (async () => 12n * 10n ** 17n),
    writeHoldings:
      over.writeHoldings ??
      ((source, address, held) => writeOldHoldings(config, balances, source, address, held)),
    progress: (done) => void progress.push(done),
    marks: {
      destinations: (s) => {
        marked.push(s)
        setOldVersionDestinations(config, s.current.portal, s.destinations)
      },
      holdingsRead: (address) => markOldHoldingsRead(config, address),
      holdingsKnown: (address) => oldHoldingsRead(config, address),
    },
    readLock: over.read ?? ((address) => checkUpgradeLock(session, address)),
    releaseLock: over.release ?? ((address) => releaseUpgradeLock(session, address)),
    now: () => Date.now(),
  })
  run.set(SETTLED)
  const runtime = startRuntime(Object.values(tasks!), {
    db: openDatabase(memoryBackend()),
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => 0,
  })
  stops.push(runtime.stop)
  /** Whether an action waits for the upgrade: an account not current here unless `current`. */
  const verdict = (current = false) => {
    const lock = upgradeLockNow(session, ACCOUNT)
    return upgradeVerdict({
      upgrade: status.get().state,
      current,
      locked: lock.state === "held",
      lockChecked: lock.checked,
    })
  }
  /** What the balance store holds, by scope. */
  const held = () => Object.fromEntries(balances.view.get().records.map((r) => [r.scope, r.atomic]))
  return {
    session,
    checks,
    run,
    status,
    handle,
    runtime,
    signals,
    quotes,
    registrations,
    progress,
    marked,
    held,
    verdict,
    wake: () => runtime.wake(tasks!.upgradeCheck),
    check: () => checks.view.get().check,
  }
}

describe("the upgrade check", () => {
  it("answers with nothing to move, and Home stops waiting off the metadata flow (case 1)", async () => {
    const { session, check, status, verdict } = boot(async () => scan())
    await flush()
    expect(check()?.state).toBe("answered")
    expect(status.get().state).toBe("none")
    expect(verdict()).toBeUndefined()
    expect(oldHoldingsRead(session.page.config, ACCOUNT)).toBe(true)
  })

  it("fails a probe that never answers at its bound, holding only an account not current (case 2)", async () => {
    const { check, status, verdict } = boot(never)
    await vi.advanceTimersByTimeAsync(PROBE_READ_MS - 1)
    expect(status.get().state).toBe("checking")
    expect(verdict()).toBe("holding")
    await vi.advanceTimersByTimeAsync(1)
    expect(check()).toMatchObject({ state: "failed", failure: { code: "timeout" } })
    expect(verdict()).toBe("upgrade")
    expect(verdict(true)).toBeUndefined()
  })

  it("reads nothing with the wallet locked, through a re-check until it reads (case 3)", async () => {
    let load = async (): Promise<ResidualScan> => {
      throw new WalletError("account.locked", "probe skipped")
    }
    const answers: ((s: ResidualScan) => void)[] = []
    const { checks, check, status, wake } = boot(() => load())
    await flush()
    expect(check()).toMatchObject({ state: "failed", failure: { code: "account.locked" } })
    expect(status.get().state).toBe("failed")
    expect(readNothing(checks.view.get())).toBe(true)
    load = () => new Promise((resolve) => answers.push(resolve))
    wake()
    await flush()
    expect(check()?.state).toBe("checking")
    expect(readNothing(checks.view.get())).toBe(true)
    answers[0]!(scan())
    await flush()
    expect(readNothing(checks.view.get())).toBe(false)
  })

  it.each([
    ["its error", () => new ManifestUnavailableError(new Error("fetch failed"))],
    ["its code", () => new WalletError("migration.manifestUnavailable")],
  ])(
    "keeps checking quietly while the manifest is unread by %s, until the run's bound (case 4)",
    async (_case, unread) => {
      let load = async (): Promise<ResidualScan> => {
        throw unread()
      }
      const { check, status } = boot(() => load())
      await vi.advanceTimersByTimeAsync(CHECK_RUN_MS - 1)
      expect(check()).toMatchObject({ state: "checking", failure: { code: expect.any(String) } })
      expect(status.get().state).toBe("checking")
      // The backoff's retries land at 5, 15, 35, 65, 95 and 125 s.
      await vi.advanceTimersByTimeAsync(125_000 - CHECK_RUN_MS + 1)
      expect(check()?.state).toBe("failed")
      load = async () => scan()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(check()?.state).toBe("answered")
      expect(status.get().state).toBe("none")
    },
  )

  it("joins the slow load on a retry, which answers", async () => {
    const answers: ((s: ResidualScan) => void)[] = []
    const { check, signals } = boot(() => new Promise((resolve) => answers.push(resolve)))
    await vi.advanceTimersByTimeAsync(PROBE_READ_MS + 5_000)
    expect(check()).toMatchObject({ run: 2, state: "failed" })
    answers[0]!(scan(true))
    await flush()
    expect(signals).toHaveLength(1)
    expect(check()).toMatchObject({ run: 2, state: "answered", answer: { probeIncomplete: true } })
  })

  it("starts no second load on a backoff retry while one is in flight", async () => {
    const { check, signals } = boot(never)
    await vi.advanceTimersByTimeAsync(CHECK_RUN_MS + 30_000)
    expect(check()!.run).toBeGreaterThan(2)
    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(false)
  })

  it("starts a fresh check on a wake, reading the probe again", async () => {
    const { check, wake, signals } = boot(async () => scan())
    await flush()
    const first = check()!
    await vi.advanceTimersByTimeAsync(1_000)
    wake()
    await flush()
    expect(signals).toHaveLength(2)
    expect(check()).toMatchObject({ run: first.run + 1, state: "answered" })
    expect(check()!.since).toBeGreaterThan(first.since)
  })

  it("checks again under a new name, dropping the last name's scan", async () => {
    let load = async () => scan()
    const { checks, check, handle, signals } = boot(() => load())
    await flush()
    expect(checks.view.get().scan).toBeDefined()
    load = never
    handle.set("tagb")
    await flush()
    expect(signals).toHaveLength(2)
    expect(check()).toMatchObject({ run: 2, handle: "tagb", state: "checking" })
    expect(checks.view.get().scan).toBeUndefined()
  })

  it("writes nothing for a run that a Session close aborts", async () => {
    const answers: ((s: ResidualScan) => void)[] = []
    const { session, check, runtime } = boot(() => new Promise((resolve) => answers.push(resolve)))
    await flush()
    runtime.stop()
    answers[0]!(scan())
    await flush()
    expect(check()).toEqual({
      run: 1,
      since: expect.any(Number),
      handle: "taga",
      state: "checking",
    })
    expect(oldHoldingsRead(session.page.config, ACCOUNT)).toBe(false)
  })
})

describe("the old versions' reads", () => {
  /** The balance store's entry of each old version, keyed as Home reads it. */
  const scopes = (session: Session, entries: [HistoricResidualSummary, bigint][]) =>
    Object.fromEntries(
      entries.map(([r, atomic]) => [
        oldVersionScope(session.page.config, r.tuple.portal, ACCOUNT),
        atomic,
      ]),
    )

  it("writes what each old version holds once the run answers, a complete empty one at zero", async () => {
    const funded = old("0a")
    const empty = old("0c", { balance: 0n })
    const { session, check, run, status, held } = boot(async () => onFlow([funded, empty]), {
      quote: async () => quoted(7n),
    })
    run.set(FLOW)
    await flush()
    expect(check()).toMatchObject({ state: "answered", answer: { holdingsMissing: false } })
    expect(held()).toEqual(
      scopes(session, [
        [funded, 7n],
        [empty, 0n],
      ]),
    )
    expect(oldHoldingsRead(session.page.config, ACCOUNT)).toBe(true)
    expect(status.get()).toMatchObject({ state: "offered", registration: true })
  })

  it("fails an old version's quote that never answers at its bound (case 8)", async () => {
    const { check, run, status } = boot(async () => onFlow([old("0a")]))
    run.set(FLOW)
    await vi.advanceTimersByTimeAsync(QUOTE_READ_MS - 1)
    expect(check()?.state).toBe("checking")
    await vi.advanceTimersByTimeAsync(1)
    expect(check()).toMatchObject({ state: "answered", answer: { quoteFailed: true } })
    expect(status.get().state).toBe("failed")
  })

  it("fails a share price that never answers at its bound, quoting on", async () => {
    const savings = old("0a")
    const destinations = new Map([
      [savings.tuple.portal, { tuple: { portal: "0x" + "bb".repeat(20) } }],
    ])
    const { check, run, quotes } = boot(async () => onFlow([savings], destinations), {
      sharePrice: hung,
      quote: async () => quoted(1n),
    })
    run.set(FLOW)
    await vi.advanceTimersByTimeAsync(QUOTE_READ_MS - 1)
    expect(quotes).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(check()).toMatchObject({ state: "answered", answer: { quoteFailed: true } })
    expect(quotes).toHaveLength(1)
  })

  it("fails a registration check that never answers at its bound (case 7)", async () => {
    const { check, run, status } = boot(async () => onFlow([]), { registration: hung })
    run.set(FLOW)
    await vi.advanceTimersByTimeAsync(REGISTRATION_READ_MS - 1)
    expect(check()?.state).toBe("checking")
    await vi.advanceTimersByTimeAsync(1)
    expect(check()).toMatchObject({ state: "answered", answer: { registration: { failed: true } } })
    expect(status.get().state).toBe("failed")
  })

  it("reads the registration check beside the quotes, and answers once both land", async () => {
    let quote!: (read: OldVersionRead) => void
    const { check, run, registrations } = boot(async () => onFlow([old("0a")]), {
      quote: () => new Promise((resolve) => (quote = resolve)),
      registration: async () => true,
    })
    run.set(FLOW)
    await flush()
    expect(registrations).toHaveLength(1)
    expect(check()?.state).toBe("checking")
    quote(quoted(0n))
    await flush()
    expect(check()).toMatchObject({ state: "answered", answer: { registration: { needed: true } } })
  })

  it("reads an incomplete probe as failed only once the quotes land", async () => {
    let quote!: (read: OldVersionRead) => void
    const { checks, check, run, status } = boot(
      async () => onFlow([old("0a"), old("0b", { incomplete: true, balance: 0n })]),
      { quote: () => new Promise((resolve) => (quote = resolve)) },
    )
    run.set(FLOW)
    await flush()
    expect(checks.view.get().scan).toBeDefined()
    expect(status.get().state).toBe("checking")
    quote(quoted(0n))
    await flush()
    expect(check()).toMatchObject({ state: "answered", answer: { probeIncomplete: true } })
    expect(status.get().state).toBe("failed")
  })

  it("quotes the old versions that move into this version first", async () => {
    const savings = old("0a")
    const main = old("0b")
    const destinations = new Map([
      [savings.tuple.portal, { tuple: { portal: "0x" + "bb".repeat(20) } }],
    ])
    const { quotes, progress } = boot(async () => onFlow([savings, main], destinations), {
      quote: async () => quoted(1n),
    })
    await flush()
    expect(quotes.map((ask) => ask.source)).toEqual([main.tuple, savings.tuple])
    expect(progress).toEqual([0, 1])
  })

  it("reads each old version again on a wake, not on a backoff retry", async () => {
    const { quotes, wake } = boot(async () => onFlow([old("0a")]), {
      quote: async () => quoted(1n),
    })
    await flush()
    expect(quotes).toHaveLength(1)
    wake()
    await flush()
    expect(quotes).toHaveLength(2)
  })

  it("joins an old version's load in flight on a backoff retry", async () => {
    const sources = ["0a", "0b", "0c", "0d", "0e"].map((byte) => old(byte))
    const { check, quotes } = boot(async () => onFlow(sources))
    await vi.advanceTimersByTimeAsync(CHECK_RUN_MS + 6_000)
    expect(check()!.run).toBe(2)
    expect(quotes).toHaveLength(4)
  })

  it("joins the registration check's load in flight on a backoff retry", async () => {
    const sources = ["0a", "0b", "0c", "0d", "0e"].map((byte) => old(byte))
    const { check, registrations } = boot(async () => onFlow(sources), { registration: hung })
    await vi.advanceTimersByTimeAsync(CHECK_RUN_MS + 6_000)
    expect(check()!.run).toBe(2)
    expect(registrations).toHaveLength(1)
  })

  it("drops the check in flight when a run moves funds, quoting nothing from its late scan", async () => {
    const a = old("0a")
    const answers: ((s: ResidualScan) => void)[] = []
    const { checks, check, quotes, wake } = boot(
      () => new Promise((resolve) => answers.push(resolve)),
    )
    await flush()
    const first = check()!.run
    void checks.moved(wake)
    answers[0]!(onFlow([a]))
    await flush()
    expect(quotes).toEqual([])
    expect(checks.view.get().scan).toBeUndefined()
    answers[1]!(onFlow([a]))
    await flush()
    expect(check()).toMatchObject({ run: first + 2, state: "checking" })
    expect(quotes.map((ask) => ask.source)).toEqual([a.tuple])
  })

  it("runs the check a move asked for once the account is back, when it could not run then", async () => {
    const account = toggled()
    const { checks, check, wake } = boot(async () => scan(), { account: account.service })
    await flush()
    const first = check()!.run
    expect(check()?.state).toBe("answered")
    account.down()
    await checks.moved(wake)
    expect(check()).toMatchObject({ run: first + 1, state: "checking" })
    account.up()
    await flush()
    expect(check()).toMatchObject({ run: first + 2, state: "answered" })
  })

  it("runs one check for a move the Task takes at once", async () => {
    const { checks, check, signals, wake } = boot(async () => scan())
    await flush()
    const first = check()!.run
    await checks.moved(wake)
    await flush()
    expect(signals).toHaveLength(2)
    expect(check()).toMatchObject({ run: first + 2, state: "answered" })
  })

  it("adds no backoff step for a run a move supersedes", async () => {
    const { checks, check, wake } = boot(never)
    await flush()
    void checks.moved(wake)
    await flush()
    const next = check()!.run
    await vi.advanceTimersByTimeAsync(PROBE_READ_MS)
    expect(check()).toMatchObject({ run: next, state: "failed" })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(check()!.run).toBe(next + 1)
  })

  it("fails at the run's bound while a holdings write stalls", async () => {
    const { check, run } = boot(async () => onFlow([old("0a")]), {
      quote: async () => quoted(7n),
      writeHoldings: hung,
    })
    run.set(FLOW)
    await vi.advanceTimersByTimeAsync(CHECK_RUN_MS)
    expect(check()).toMatchObject({ state: "failed", failure: { code: "timeout" } })
  })

  it("writes no more holdings once a move supersedes the run mid-write", async () => {
    const [a, b] = [old("0a"), old("0b")]
    let load = async () => onFlow([a, b])
    const written: string[] = []
    let release!: () => void
    const { checks, wake } = boot(() => load(), {
      quote: async () => quoted(7n),
      writeHoldings: async (source) => {
        written.push(source.portal)
        if (written.length === 1) await new Promise<void>((resolve) => (release = resolve))
      },
    })
    await flush()
    expect(written).toEqual([a.tuple.portal])
    load = never
    void checks.moved(wake)
    release()
    await flush()
    expect(written).toEqual([a.tuple.portal])
  })

  it("marks nothing for a run a move supersedes during its last write", async () => {
    let load = async () => onFlow([old("0a")])
    let release!: () => void
    const { session, checks, wake, marked } = boot(() => load(), {
      quote: async () => quoted(7n),
      writeHoldings: () => new Promise<void>((resolve) => (release = resolve)),
    })
    await flush()
    load = never
    void checks.moved(wake)
    release()
    await flush()
    expect(marked).toEqual([])
    expect(oldHoldingsRead(session.page.config, ACCOUNT)).toBe(false)
  })

  it("logs a failed holdings write under its code, leaving the holdings unread", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { check, run } = boot(async () => onFlow([old("0a")]), {
      quote: async () => quoted(7n),
      writeHoldings: async () => {
        throw new Error("write failed")
      },
    })
    run.set(FLOW)
    await flush()
    expect(check()).toMatchObject({ state: "answered", answer: { holdingsMissing: true } })
    expect(warn).toHaveBeenCalledWith("[balance.unread]", expect.any(Error))
    warn.mockRestore()
  })

  it("logs an old version read that fails under its code, leaving its quote failed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { check, run } = boot(async () => onFlow([old("0a")]), {
      quote: async () => {
        throw new Error("read failed")
      },
    })
    run.set(FLOW)
    await flush()
    expect(check()).toMatchObject({ state: "answered", answer: { quoteFailed: true } })
    expect(warn).toHaveBeenCalledWith(
      "[balance.unread]",
      expect.objectContaining({ code: "balance.unread" }),
    )
    warn.mockRestore()
  })

  it("misses no holdings a check read once before, when this one leaves one unread", async () => {
    const { session, check, run } = boot(async () => onFlow([old("0a")]), {
      quote: async () => ({ ...quoted(7n), unread: true }),
    })
    markOldHoldingsRead(session.page.config, ACCOUNT)
    run.set(FLOW)
    await flush()
    expect(check()).toMatchObject({ state: "answered", answer: { holdingsMissing: false } })
  })

  it("leaves an old version the probe read in part unread, with no zero written", async () => {
    const { session, check, held } = boot(async () =>
      onFlow([old("0b", { incomplete: true, balance: 0n })]),
    )
    await flush()
    expect(check()).toMatchObject({ state: "answered", answer: { holdingsMissing: true } })
    expect(held()).toEqual({})
    expect(oldHoldingsRead(session.page.config, ACCOUNT)).toBe(false)
  })

  it("writes nothing and starts no read once the run's bound passes", async () => {
    const sources = ["0a", "0b", "0c", "0d", "0e", "0f"].map((byte) => old(byte))
    const { session, check, quotes, marked, held } = boot(async () => onFlow(sources), {
      quote: (ask) => (ask.source === sources[0]!.tuple ? Promise.resolve(quoted(7n)) : hung()),
    })
    await vi.advanceTimersByTimeAsync(CHECK_RUN_MS)
    expect(check()).toMatchObject({ state: "failed", failure: { code: "timeout" } })
    expect(quotes).toHaveLength(5)
    expect(held()).toEqual({})
    expect(marked).toEqual([])
    expect(oldHoldingsRead(session.page.config, ACCOUNT)).toBe(false)
  })

  it("retries a read the manifest fails quietly, until the run's bound", async () => {
    let registration = async (): Promise<boolean> => {
      throw new ManifestUnavailableError(new Error("fetch failed"))
    }
    const { check, run, status } = boot(async () => onFlow([]), {
      registration: () => registration(),
    })
    run.set(FLOW)
    await vi.advanceTimersByTimeAsync(CHECK_RUN_MS - 1)
    expect(check()).toMatchObject({ state: "checking", failure: { code: expect.any(String) } })
    expect(status.get().state).toBe("checking")
    await vi.advanceTimersByTimeAsync(125_000 - CHECK_RUN_MS + 1)
    expect(check()?.state).toBe("failed")
    registration = async () => false
    await vi.advanceTimersByTimeAsync(30_000)
    expect(check()?.state).toBe("answered")
  })

  it("reads the registration check while a saved run resumes, counting it once none does", async () => {
    const { run, status, registrations } = boot(async () => onFlow([]), {
      registration: async () => true,
    })
    run.set({ ...FLOW, resuming: true })
    await flush()
    expect(registrations).toHaveLength(1)
    run.set(FLOW)
    expect(status.get()).toMatchObject({ state: "offered", registration: true })
    expect(registrations).toHaveLength(1)
  })
})

describe("the upgrade lock", () => {
  it("fails a lock read at its bound, sending an unchecked lock to the sheet, then reads it", async () => {
    let reads = 0
    const own = openTestSession()
    const { check, checks, status, verdict } = boot(async () => scan(), {
      session: own,
      read: (address) => (reads++ ? checkUpgradeLock(own, address) : never().then(() => {})),
    })
    await vi.advanceTimersByTimeAsync(LOCK_READ_MS)
    expect(check()?.state).toBe("answered")
    expect(checks.view.get().lockFailure).toMatchObject({ code: "timeout" })
    expect(status.get().state).toBe("failed")
    expect(verdict()).toBe("upgrade")
    await vi.advanceTimersByTimeAsync(2_000)
    expect(checks.view.get().lockFailure).toBeUndefined()
    expect(upgradeLockNow(own, ACCOUNT).checked).toBe(true)
    expect(status.get().state).toBe("none")
  })

  it("releases the lock each time the upgrade reads none, retrying a refused release", async () => {
    const own = openTestSession()
    await checkUpgradeLock(own, ACCOUNT)
    await acquireUpgradeLock(own, ACCOUNT, 7n)
    let refused = true
    const { run } = boot(async () => scan(), {
      session: own,
      release: async (address) => {
        if (!refused) return releaseUpgradeLock(own, address)
        refused = false
        throw new WalletError("migration.upgradeUnfinished")
      },
    })
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")
    await vi.advanceTimersByTimeAsync(2_000)
    expect(upgradeLock(own, ACCOUNT).state).toBe("released")
    // A run taken after the release: the upgrade reads none again once it ends.
    await acquireUpgradeLock(own, ACCOUNT, 7n)
    run.set(NO_RUN)
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")
    run.set(SETTLED)
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("released")
  })
})

describe("a hand-off", () => {
  it("starts the new session's status at checking, holding only an account not current", async () => {
    const page = sessionPage()
    const visitor = page.switchTo(namespaceOf(null))
    const { upgradeChecks } = visitor
    upgradeChecks.answer(upgradeChecks.begin(0, true, undefined)!, scan(), NOTHING_READ)
    visitor.upgradeRun.set(SETTLED)
    expect(visitor.upgradeStatus.get().state).toBe("none")

    const signedIn = page.switchTo(namespaceOf(ACCOUNT))
    expect(signedIn).not.toBe(visitor)
    expect(signedIn.upgradeStatus.get().state).toBe("checking")
    await markCreatedHere(signedIn, ACCOUNT)
    await checkUpgradeLock(signedIn, ACCOUNT)
    await checkUpgradeLock(signedIn, OTHER)
    expect(await claimVerdictNow(signedIn, ACCOUNT)).toBe("open")
    expect(await claimVerdictNow(signedIn, OTHER)).toBe("holding")
  })
})
