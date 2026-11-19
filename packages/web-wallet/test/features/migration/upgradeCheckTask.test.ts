// @vitest-environment node
// The upgrade check's Tasks over a session's real stores, the probe's load faked at the remote.
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  WalletError,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { claimVerdictNow, upgradeVerdict } from "../../../src/features/actionGate"
import { ManifestUnavailableError } from "../../../src/features/migration/freezeWatch"
import {
  markOldHoldingsRead,
  oldHoldingsRead,
  setOldVersionDestinations,
} from "../../../src/features/migration/oldVersionBalance"
import type { ResidualScan } from "../../../src/features/migration/residualProbe"
import {
  CHECK_RUN_MS,
  LOCK_READ_MS,
  PROBE_READ_MS,
  upgradeChecking,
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
  } = {},
) {
  const session = over.session ?? openTestSession()
  const { config } = session.page
  const handle = memoryStore<string | undefined>("taga")
  const signals: AbortSignal[] = []
  const { checks, run, status, tasks } = upgradeChecking({
    wallet: fixed("wallet", {} as ObsidionWallet),
    account: fixed("account", {
      getAddress: () => ({ toString: () => ACCOUNT }),
    } as unknown as ObsidionAccount),
    handle,
    probe: session.page.query<[string | undefined], ResidualScan>("residualProbe", {
      load: (_handle, signal) => {
        signals.push(signal)
        return load(signal)
      },
    }),
    marks: {
      destinations: (s) => setOldVersionDestinations(config, s.current.portal, s.destinations),
      holdingsRead: (address) => markOldHoldingsRead(config, address),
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
  return {
    session,
    checks,
    run,
    status,
    handle,
    runtime,
    signals,
    verdict,
    wake: () => void runtime.wake(tasks!.upgradeCheck),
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
    upgradeChecks.answer(upgradeChecks.begin(0, true, undefined)!, scan())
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
