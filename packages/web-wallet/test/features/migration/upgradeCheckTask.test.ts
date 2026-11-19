// @vitest-environment node
// The upgrade check's Tasks over a session's real stores, the probe's load faked at the remote.
import { WalletError } from "@obsidion/front-core"
import type { AccountRecordState } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { claimVerdictNow } from "../../../src/features/actionGate"
import { ManifestUnavailableError } from "../../../src/features/migration/freezeWatch"
import type { HistoricResidualSummary } from "../../../src/features/migration/historicResiduals"
import {
  markOldHoldingsRead,
  markUpgradeMovesFunds,
  oldHoldingsRead,
  oldVersionScope,
} from "../../../src/features/migration/oldVersionBalance"
import type { OldVersionRead } from "../../../src/features/migration/oldVersionReads"
import type { ResidualScan } from "../../../src/features/migration/residualProbe"
import {
  CHECK_RUN_MS,
  LOCK_READ_MS,
  NOTHING_READ,
  PROBE_READ_MS,
  QUOTE_READ_MS,
  RECORD_CHECK_WAIT_MS,
  REGISTRATION_READ_MS,
} from "../../../src/features/migration/upgradeCheck"
import {
  acquireUpgradeLock,
  checkUpgradeLock,
  markCreatedHere,
  releaseUpgradeLock,
  upgradeLock,
  upgradeLockNow,
} from "../../../src/features/migration/upgradeLock"
import { NO_RUN, readNothing, type MountFacts } from "../../../src/features/migration/upgradeState"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"
import { closeSession, namespaceOf, type Session } from "../../../src/session/session"
import { openTestSession, sessionPage } from "../../support/session"
import {
  ACCOUNT,
  boot,
  FLOW,
  flush,
  hung,
  never,
  old,
  onFlow,
  OTHER,
  quoted,
  scan,
  SETTLED,
  stopChecks,
  toggled,
} from "../../support/upgradeChecks"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  stopChecks()
  closeSession()
  vi.useRealTimers()
})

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

describe("boot's choice", () => {
  const choice = (b: ReturnType<typeof boot>) => b.checks.view.get().choice

  it.each<[string, boolean, () => Promise<AccountRecordState>]>([
    ["names another account", true, async () => "other"],
    ["names this one", false, async () => "current"],
    ["names none", false, async () => "none"],
    ["can't be read", false, async () => Promise.reject(new WalletError("unknown", "unreachable"))],
  ])("reads a record that %s as 1 Choose: %s", async (_, chosen, record) => {
    const booted = boot(never, { record })
    await flush()
    expect(choice(booted)).toBe(chosen)
  })

  it("chooses Home once the record misses its bound, keeping Home when it answers late", async () => {
    let answer!: (state: AccountRecordState) => void
    const booted = boot(never, { record: () => new Promise((resolve) => (answer = resolve)) })
    await vi.advanceTimersByTimeAsync(RECORD_CHECK_WAIT_MS - 1)
    expect(choice(booted)).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(choice(booted)).toBe(false)
    answer("other")
    await flush()
    expect(choice(booted)).toBe(false)
  })

  it("logs a record read that fails under its code, choosing Home", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const booted = boot(never, {
      record: async () => {
        throw new Error("read failed")
      },
    })
    await flush()
    expect(choice(booted)).toBe(false)
    expect(warn).toHaveBeenCalledWith("[unknown]", expect.any(Error))
    warn.mockRestore()
  })

  it("writes no choice for a read the account's leaving ends", async () => {
    const account = toggled()
    const booted = boot(never, { account: account.service, record: hung })
    await flush()
    account.down()
    await vi.advanceTimersByTimeAsync(RECORD_CHECK_WAIT_MS)
    expect(choice(booted)).toBeUndefined()
  })

  it("chooses from this browser's last answer, reading no record", async () => {
    const session = openTestSession()
    markUpgradeMovesFunds(session.page.config, ACCOUNT, true)
    const booted = boot(never, { session, record: async () => "none" })
    await flush()
    expect(choice(booted)).toBe(true)
    expect(booted.records).toHaveLength(0)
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

describe("an orphaned upgrade lock", () => {
  const LEFT = old("03").tuple.portal
  const LISTED = old("04")
  const pinned = (own: Session) => own.page.config.oxideProfile.portal.toLowerCase()
  /** A run an older build left unfinished on this deployment, for `source`. */
  async function leave(own: Session, source: string) {
    const run = `metadata-migration/${pinned(own)}/${source}/${ACCOUNT}`
    await webStorage.setItem("metadata-migration/runs", JSON.stringify([run]))
    await webStorage.setItem(run, JSON.stringify({ phase: "arriving" }))
    return run
  }
  /** The check's Tasks over `own`, the probe answering `load` only once `answer` is called. */
  function bootHeld(own: Session, load: () => Promise<ResidualScan>) {
    let answer!: () => void
    const read = new Promise<void>((resolve) => (answer = resolve))
    return { ...boot(() => read.then(load), { session: own }), answer }
  }
  /** A run left on `LEFT`, and a first boot that released the lock over it. */
  async function setAside(own: Session) {
    await leave(own, LEFT)
    const { answer } = bootHeld(own, async () => scan())
    await flush()
    answer()
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("released")
    stopChecks()
  }

  it("releases once a complete check no longer lists the run's source, opening Deposit and leaving the run's record", async () => {
    const own = openTestSession()
    const run = await leave(own, LEFT)
    let answer!: (found: ResidualScan) => void
    const { status, verdict } = boot(() => new Promise((resolve) => (answer = resolve)), {
      session: own,
    })
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")
    expect(verdict()).toBe("upgrade")

    answer(scan())
    await flush()
    expect(status.get().state).toBe("none")
    expect(upgradeLock(own, ACCOUNT).state).toBe("released")
    expect(verdict()).toBeUndefined()
    expect(JSON.parse((await webStorage.getItem(run))!)).toEqual({ phase: "arriving" })
  })

  it.each<
    [
      string,
      (pinned: string) => string,
      (pinned: string) => Promise<ResidualScan>,
      MountFacts,
      string,
    ]
  >([
    [
      "a run whose source the check lists",
      () => LISTED.tuple.portal,
      async () => ({ ...scan(), historic: [LISTED.tuple] }),
      SETTLED,
      "none",
    ],
    [
      "a run whose source awaits its freeze",
      () => old("05").tuple.portal,
      async () => ({
        ...scan(),
        residuals: [
          old("05", { frozen: false, awaitingFreeze: true, balance: 10n, hasResiduals: true }),
        ],
      }),
      SETTLED,
      "none",
    ],
    [
      "this version's own run",
      (portal) => portal,
      async (portal) => ({ ...scan(), current: { ...scan().current, portal } }),
      SETTLED,
      "none",
    ],
    [
      "an incomplete scan",
      () => LEFT,
      async () => ({
        ...scan(),
        historic: [LISTED.tuple],
        residuals: [old("04", { incomplete: true })],
      }),
      SETTLED,
      "failed",
    ],
    [
      "a failed check",
      () => LEFT,
      () => Promise.reject(new WalletError("unknown", "node down")),
      SETTLED,
      "failed",
    ],
    ["a live run", () => LEFT, async () => scan(), { ...SETTLED, runActive: true }, "running"],
    [
      "a followed run",
      () => LEFT,
      async () => scan(),
      { ...SETTLED, followingRun: true, followed: [LEFT] },
      "running",
    ],
  ])("keeps the lock for %s", async (_, source, load, facts, state) => {
    const own = openTestSession()
    await leave(own, source(pinned(own)))
    const { answer, run, status } = bootHeld(own, () => load(pinned(own)))
    run.set(facts)
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")

    answer()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(status.get().state).toBe(state)
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")
  })

  it("writes nothing from a release that outlives its bound", async () => {
    const own = openTestSession()
    await leave(own, LEFT)
    const { upgrades } = own.page.rollup
    const read = upgrades.unfinished.bind(upgrades)
    let late!: () => void
    const held = new Promise<void>((resolve) => (late = resolve))
    let answer!: (found: ResidualScan) => void
    const { run, status } = boot(() => new Promise((resolve) => (answer = resolve)), {
      session: own,
      release: (address, listed, signal) => {
        vi.spyOn(upgrades, "unfinished").mockImplementationOnce(async (...args) => {
          const found = await read(...args)
          await held
          return found
        })
        return releaseUpgradeLock(own, address, listed, signal)
      },
    })
    await flush()
    answer(scan())
    await vi.advanceTimersByTimeAsync(LOCK_READ_MS)
    // The user's own run starts once the release's bound has passed.
    run.set({ ...SETTLED, runActive: true })
    late()
    await flush()
    expect(status.get().state).toBe("running")
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")
  })

  it("writes nothing from a release whose run ended while its write waited", async () => {
    const own = openTestSession()
    await leave(own, LEFT)
    let answer!: (found: ResidualScan) => void
    const { run, status } = boot(() => new Promise((resolve) => (answer = resolve)), {
      session: own,
    })
    await flush()
    let free!: () => void
    const busy = own.db.write(() => new Promise<void>((resolve) => (free = resolve)))
    answer(scan())
    await flush()
    // The status leaves none while the release waits for the writer.
    run.set({ ...SETTLED, runActive: true })
    free()
    await busy
    await flush()
    expect(status.get().state).toBe("running")
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")
  })

  it("takes no lock on a reload after the release, so Deposit opens before the check answers", async () => {
    const own = openTestSession()
    await setAside(own)

    const { verdict } = bootHeld(own, async () => scan())
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("released")
    expect(verdict(true)).toBeUndefined()
  })

  it("takes the lock again once a check lists the set-aside run's source again, and keeps it", async () => {
    const own = openTestSession()
    await setAside(own)

    const { answer, status } = bootHeld(own, async () => ({
      ...scan(),
      historic: [old("03").tuple],
    }))
    await flush()
    expect(upgradeLock(own, ACCOUNT).state).toBe("released")
    answer()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(status.get().state).toBe("none")
    expect(upgradeLock(own, ACCOUNT).state).toBe("held")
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
