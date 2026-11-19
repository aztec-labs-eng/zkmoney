/**
 * The upgrade check: whether the account still holds funds on old versions, read by **Tasks** with
 * every wait bounded. Its record changes only through `upgradeCheckTransition`.
 */
import {
  derived,
  memoryStore,
  task,
  UNREAD,
  within,
  type Backoff,
  type Query,
  type QueryEntry,
  type ReadonlyStore,
  type Service,
} from "@obsidion/front-core"
import {
  bestEffort,
  toFailure,
  WalletError,
  type ErrorCode,
  type Failure,
} from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  AccountRecordState,
  MigrationSourceQuote,
  ObsidionAccount,
  ObsidionWallet,
} from "@obsidion/sdk"
import type { RegistrationPending } from "../registration/registrationRail"
import { FREEZE_POLL_MS } from "./freezeWatch"
import type { OldHoldings } from "./oldVersionBalance"
import type { OldVersionAsk, OldVersionRead } from "./oldVersionReads"
import type { ResidualScan } from "./residualProbe"
import {
  holdsBalance,
  holdsFunds,
  liveSource,
  NO_RUN,
  railCarries,
  sameStatus,
  selectUpgradeStatus,
  upgradeFacts,
} from "./upgradeState"

export const LOCK_READ_MS = 10_000
export const PROBE_READ_MS = 60_000
export const QUOTE_READ_MS = 30_000
export const REGISTRATION_READ_MS = 30_000
export const RAIL_READ_MS = 30_000
export const REGISTERED_HERE_READ_MS = 10_000
/** How long boot waits for the account's record before it shows Home. */
export const RECORD_CHECK_WAIT_MS = 3_000
/** A check with no answer by then reads failed, an unreadable manifest's quiet retries included. */
export const CHECK_RUN_MS = 120_000
const CHECK_BACKOFF: Backoff = { baseMs: 5_000, maxMs: FREEZE_POLL_MS }
const LOCK_BACKOFF: Backoff = { baseMs: 2_000, maxMs: 12_000 }

/** What the check read past its probe. */
export interface CheckReads {
  /** Each quoted old version's quote, by portal. */
  quotes: ReadonlyMap<string, MigrationSourceQuote>
  /** The sUSDS share price of each destination other than the pinned one, by portal. */
  prices: ReadonlyMap<string, bigint>
  /** A quote or a share price could not be read. */
  quoteFailed: boolean
  /** No check has read every old version's holdings yet, and this one left one unread. */
  holdingsMissing: boolean
  /**
   * Whether the account's record still needs its update; asked only of a complete scan. `finishing`:
   * the sponsored rail still holds a named account's registration, which this browser did not send.
   */
  registration?: { needed: boolean; finishing?: boolean } | { failed: true }
}

/** Off the metadata flow the check reads nothing past its probe. */
export const NOTHING_READ: Readonly<CheckReads> = {
  quotes: new Map(),
  prices: new Map(),
  quoteFailed: false,
  holdingsMissing: false,
}

export interface UpgradeCheckAnswer extends CheckReads {
  /** An old version could not be read in full. */
  probeIncomplete: boolean
}

/** A check's latest run. `since`: when the runs since its last wake began. */
export type CheckRun = { run: number; since: number; handle: string | undefined } & (
  | { state: "checking"; failure?: Failure }
  | { state: "answered"; answer: UpgradeCheckAnswer }
  | { state: "failed"; failure: Failure }
)

export interface UpgradeCheckRecord {
  /** The lock read's last failure, until it reads. */
  lockFailure?: Failure
  check?: CheckRun
  /** The last answer's scan, kept through a re-check under the same name. */
  scan?: ResidualScan
  /** Boot's choice: 1 Choose stands in for Home while the check runs. */
  choice?: boolean
}

export type UpgradeCheckEvent =
  | { type: "begin"; run: number; at: number; woken: boolean; handle: string | undefined }
  /** The probe answered: its scan shows while the rest is read. */
  | { type: "scan"; run: number; scan: ResidualScan }
  | { type: "answer"; run: number; scan: ResidualScan; read: CheckReads }
  /** `quiet`: the manifest could not be read, which retries unseen until `CHECK_RUN_MS`. */
  | { type: "fail"; run: number; at: number; failure: Failure; quiet: boolean }
  /** A run moved funds the check counted: the next run checks anew. */
  | { type: "moved" }
  | { type: "lock"; failure?: Failure }
  | { type: "choose"; choose: boolean }

/**
 * A woken run starts a new check, keeping the last failure; a backoff retry goes on with the last
 * one. Only the latest run answers or fails, once, so a read that outlived its bound lands nowhere.
 */
export function upgradeCheckTransition(
  record: UpgradeCheckRecord,
  e: UpgradeCheckEvent,
): UpgradeCheckRecord | undefined {
  if (e.type === "lock") {
    const { lockFailure: _, ...rest } = record
    return e.failure ? { ...rest, lockFailure: e.failure } : rest
  }
  // The first choice stands, until 1 Choose leaves the screen for good.
  if (e.type === "choose")
    return record.choice === false || (record.choice && e.choose)
      ? undefined
      : { ...record, choice: e.choose }
  const c = record.check
  // As a wake, though no run begins: the run in flight, if any, answers nothing.
  if (e.type === "moved")
    return (
      c &&
      upgradeCheckTransition(record, {
        type: "begin",
        run: c.run + 1,
        at: c.since,
        woken: true,
        handle: c.handle,
      })
    )
  if (e.type === "begin") {
    if (c && e.run <= c.run) return undefined
    // Another name's scan is not this one's.
    const { scan: _, ...unscanned } = record
    const kept = c?.handle === e.handle ? record : unscanned
    if (!c || e.woken) {
      const failure = c && c.state !== "answered" ? c.failure : undefined
      const check = { run: e.run, since: e.at, handle: e.handle, state: "checking" as const }
      return { ...kept, check: failure ? { ...check, failure } : check }
    }
    if (c.state === "answered") return undefined
    return { ...kept, check: { ...c, run: e.run, handle: e.handle } }
  }
  if (!c || c.run !== e.run || c.state === "answered") return undefined
  const { run, since, handle } = c
  if (e.type === "scan") return c.state === "checking" ? { ...record, scan: e.scan } : undefined
  if (e.type === "answer") {
    const answer = { ...e.read, probeIncomplete: e.scan.residuals.some((r) => r.incomplete) }
    return { ...record, scan: e.scan, check: { run, since, handle, state: "answered", answer } }
  }
  const quiet = e.quiet && c.state === "checking" && e.at - since < CHECK_RUN_MS
  return {
    ...record,
    check: { run, since, handle, state: quiet ? "checking" : "failed", failure: e.failure },
  }
}

export type UpgradeChecks = ReturnType<typeof createUpgradeChecks>

export function createUpgradeChecks() {
  const store = memoryStore<UpgradeCheckRecord>({})
  // The moves no run took at once: the check's Task runs on it.
  const moves = memoryStore(0)
  const apply = (e: UpgradeCheckEvent) => {
    const next = upgradeCheckTransition(store.get(), e)
    if (next) store.set(next)
  }
  return {
    view: store.readonly,
    moves: moves.readonly,
    /** Starts a run, and returns the id its answer or failure carries; none when refused. */
    begin(at: number, woken: boolean, handle: string | undefined): number | undefined {
      const run = (store.get().check?.run ?? 0) + 1
      apply({ type: "begin", run, at, woken, handle })
      return store.get().check?.run === run ? run : undefined
    },
    scan: (run: number, scan: ResidualScan) => apply({ type: "scan", run, scan }),
    answer: (run: number, scan: ResidualScan, read: CheckReads) =>
      apply({ type: "answer", run, scan, read }),
    fail: (run: number, at: number, failure: Failure, quiet: boolean) =>
      apply({ type: "fail", run, at, failure, quiet }),
    lock: (failure?: Failure) => apply({ type: "lock", failure }),
    /** Boot's choice, or false once 1 Choose leaves the screen. */
    choose: (choose: boolean) => apply({ type: "choose", choose }),
    /**
     * A run moved funds the check counted: drops the check in flight and its answer, and `wake`
     * runs the next. When the Task can't run now, the Runtime runs it once it can.
     */
    moved(wake: () => Promise<void>): Promise<void> {
      apply({ type: "moved" })
      const run = store.get().check?.run
      const ran = wake()
      if (store.get().check?.run === run) moves.set(moves.get() + 1)
      return ran
    },
  }
}

/** What the check's **Tasks** read and write outside its record. */
export interface UpgradeReads {
  wallet: Service<ObsidionWallet>
  account: Service<ObsidionAccount>
  /** The account's name: the probe reads its registration addresses. */
  handle: ReadonlyStore<string | undefined>
  probe: Query<[handle: string | undefined], ResidualScan>
  quote: Query<[OldVersionAsk], OldVersionRead>
  registration: Query<[handle: string | undefined, current: OxideEnvTuple], boolean>
  /** Why the account can't ride the sponsored rail yet; false when it can. */
  rail: QueryEntry<RegistrationPending | false>
  /** This browser registered `account` on this version. */
  registeredHere: (account: string) => Promise<boolean>
  /** How the account's L1 metadata record names it. */
  record: Query<[], AccountRecordState>
  sharePrice: (portal: string, signal: AbortSignal) => Promise<bigint>
  writeHoldings: (source: OxideEnvTuple, account: string, held: OldHoldings) => Promise<unknown>
  /** Boot's sync, as each old version is read. */
  progress: (done: number, total: number) => void
  /** Home's legacy marks (ZKM-1625). */
  marks: {
    destinations(scan: ResidualScan): void
    holdingsRead(account: string): void
    /** A check read every old version's holdings for `account` once. */
    holdingsKnown(account: string): boolean
    /** The last answer here offered to move funds; undefined when none answered. */
    movedFunds(account: string): boolean | undefined
  }
  /**
   * `listed`: the sources the last scan lists, asked only while a run is unfinished. A run set
   * aside takes the lock again once they name its source.
   */
  readLock: (account: string, listed: () => readonly string[] | undefined) => Promise<void>
  /** Kept while a run whose source `listed` names, or any run without it, is unfinished. */
  releaseLock: (
    account: string,
    listed: () => readonly string[] | undefined,
    signal: AbortSignal,
  ) => Promise<void>
  now: () => number
}

/**
 * The check's record, the run's facts the migration mount writes (ZKM-1625), the status over both,
 * and, given what they read, the **Tasks** that read the check and the lock.
 */
export function upgradeChecking(reads?: UpgradeReads) {
  const checks = createUpgradeChecks()
  const run = memoryStore(NO_RUN)
  const carried = derived([reads?.rail ?? UNREAD], railCarries)
  const status = derived(
    [checks.view, run, carried],
    (record, mount, carried) => selectUpgradeStatus(upgradeFacts(record, mount, carried)).status,
    sameStatus,
  )
  const address = (account: ObsidionAccount) => account.getAddress().toString()
  const scanned = derived([checks.view], (record) => record.scan)
  /** The sources the last scan lists: a run on one may still be needed. */
  const listed = () => {
    const { scan } = checks.view.get()
    return (
      scan &&
      [scan.current, ...scan.historic, ...scan.residuals.map((r) => r.tuple)].map((t) =>
        t.portal.toLowerCase(),
      )
    )
  }
  const tasks = reads && {
    /** Probes the account's old versions after the first balance, within its bounds. */
    upgradeCheck: task("upgradeCheck", {
      needs: { wallet: reads.wallet, account: reads.account },
      on: { handle: reads.handle, moves: checks.moves },
      // The probe of old versions waits for the v6 balance.
      after: { firstBalance: true },
      every: "once",
      backoff: CHECK_BACKOFF,
      run: async ({ account, handle, signal, woken }) => {
        const id = checks.begin(reads.now(), woken, handle)
        if (id === undefined) return
        // Ends the reads and writes still going once the run's bound passes, or once the record
        // moves past it.
        const bound = new AbortController()
        const ended = AbortSignal.any([signal, bound.signal])
        const off = checks.view.subscribe(() => {
          if (checks.view.get().check?.run !== id) bound.abort()
        })
        const owner = address(account)
        const check = async () => {
          const { writes, holdingsUnread, ...read } = await readCheck(
            reads,
            handle,
            owner,
            woken,
            ended,
            (scan) => checks.scan(id, scan),
          )
          let unread = holdingsUnread
          for (const { source, held } of writes) {
            ended.throwIfAborted()
            const written = await bestEffort(
              "balance.unread",
              reads.writeHoldings(source, owner, held).then(() => true),
            )
            if (!written) unread = true
          }
          return { ...read, unread }
        }
        try {
          const { scan, unread, ...read } = await within(check(), "upgrade check", {
            ms: CHECK_RUN_MS,
            signal,
          })
          if (ended.aborted) return
          reads.marks.destinations(scan)
          if (!unread) reads.marks.holdingsRead(owner)
          const holdingsMissing = unread && !reads.marks.holdingsKnown(owner)
          checks.answer(id, scan, { ...read, holdingsMissing })
        } catch (e) {
          // The run after it answers.
          if (bound.signal.aborted) return
          if (!signal.aborted)
            checks.fail(
              id,
              reads.now(),
              toFailure(e),
              e instanceof WalletError && e.code === "migration.manifestUnavailable",
            )
          throw e
        } finally {
          off()
          bound.abort()
        }
      },
    }),
    /**
     * Boot's choice, once the account is up: this browser's last answer, else whether the account's
     * record still waits for the upgrade, read within `RECORD_CHECK_WAIT_MS`.
     */
    upgradeBootChoice: task("upgradeBootChoice", {
      needs: { account: reads.account },
      every: "once",
      run: async ({ account, signal }) => {
        const answered = reads.marks.movedFunds(address(account))
        if (answered !== undefined) return checks.choose(answered)
        const state = await within(reads.record().read(signal), "account record", {
          ms: RECORD_CHECK_WAIT_MS,
          signal,
        }).catch((error: unknown) => {
          if (signal.aborted) throw error
          return bestEffort("unknown", Promise.reject(error))
        })
        checks.choose(state === "other")
      },
    }),
    /**
     * Reads the account's upgrade lock as soon as the account is up, and again on each scan, which
     * may list again a source whose run the last release set aside.
     */
    upgradeLockRead: task("upgradeLockRead", {
      needs: { account: reads.account },
      on: { scanned },
      every: "once",
      backoff: LOCK_BACKOFF,
      run: async ({ account, signal }) => {
        try {
          await within(reads.readLock(address(account), listed), "upgrade lock read", {
            ms: LOCK_READ_MS,
            signal,
          })
        } catch (e) {
          if (!signal.aborted) checks.lock(toFailure(e))
          throw e
        }
        checks.lock()
      },
    }),
    /**
     * Releases the account's upgrade lock each time the upgrade reads `none`: the check is complete
     * and finds nothing to move or resume, so only a run whose source it lists keeps the lock.
     */
    upgradeLockRelease: task("upgradeLockRelease", {
      needs: { account: reads.account },
      when: derived([status], (s) => s.state === "none"),
      on: { status },
      every: "once",
      backoff: LOCK_BACKOFF,
      run: async ({ account, signal }) => {
        // A release that outlives its bound writes nothing.
        const bound = new AbortController()
        try {
          await within(
            reads.releaseLock(address(account), listed, AbortSignal.any([signal, bound.signal])),
            "upgrade lock release",
            { ms: LOCK_READ_MS, signal },
          )
        } finally {
          bound.abort()
        }
      },
    }),
  }
  return { checks, run, status, tasks }
}

/**
 * The check's reads, each within its own bound: the probe, then each old version's holdings and
 * quote beside the registration check, the rail and this browser's registrations. `signal` ends
 * them; a read the manifest fails ends the run.
 */
async function readCheck(
  reads: UpgradeReads,
  handle: string | undefined,
  owner: string,
  woken: boolean,
  signal: AbortSignal,
  scanned: (scan: ResidualScan) => void,
) {
  // A wake reads anew; a backoff retry joins the load in flight.
  const read = <T>(entry: QueryEntry<T>, label: string, ms: number) => {
    if (woken) entry.refresh()
    return within(entry.read(signal), label, { ms, signal })
  }
  // A read failing for another reason leaves only its own figure unread, logged under `code`.
  const settle = <T>(work: Promise<T>, code: ErrorCode, what: string): Promise<T | undefined> =>
    work.catch((error: unknown) => {
      if (
        signal.aborted ||
        (error instanceof WalletError && error.code === "migration.manifestUnavailable")
      )
        throw error
      return bestEffort(code, Promise.reject(new WalletError(code, what, { cause: error })))
    })
  const scan = await read(reads.probe(handle), "residual probe", PROBE_READ_MS)
  scanned(scan)
  const { current, residuals } = scan
  if (!current.accountMetadataRegistry)
    return { scan, writes: [], holdingsUnread: false, ...NOTHING_READ }
  const destinationOf = (tuple: OxideEnvTuple) =>
    scan.destinations.get(tuple.portal.toLowerCase())?.tuple ?? current
  const quoteAll = async () => {
    const prices = new Map<string, bigint>()
    let quoteFailed = false
    // A product destination holds sUSDS: its share price values its sources in dollars.
    for (const r of residuals.filter(holdsFunds)) {
      const destination = destinationOf(r.tuple)
      const portal = destination.portal.toLowerCase()
      if (destination === current || prices.has(portal)) continue
      const price = await settle(
        within(reads.sharePrice(destination.portal, signal), "share price", {
          ms: QUOTE_READ_MS,
          signal,
        }),
        "price.unavailable",
        `share price read for ${destination.portal}`,
      )
      if (price === undefined) quoteFailed = true
      else prices.set(portal, price)
    }
    const quotes = new Map<string, MigrationSourceQuote>()
    const writes: { source: OxideEnvTuple; held: OldHoldings }[] = []
    let holdingsUnread = false
    // The sources that move into the pinned deployment first.
    const order = [...scan.historic].sort(
      (a, b) => Number(destinationOf(b) === current) - Number(destinationOf(a) === current),
    )
    for (const [i, source] of order.entries()) {
      reads.progress(i, order.length)
      const portal = source.portal.toLowerCase()
      const r = residuals.find((x) => x.tuple.portal.toLowerCase() === portal)
      // A source waiting for its migration feature is not read until the feature appears.
      if (r && (liveSource(r) || r.awaitingFeature)) continue
      if (!r || !holdsBalance(r)) {
        // Only a complete scan says a source holds nothing.
        if (r?.incomplete) holdingsUnread = true
        else writes.push({ source, held: { amount: 0n } })
        continue
      }
      const destination = destinationOf(source)
      const found = await settle(
        read(
          reads.quote({
            handle,
            source,
            destination,
            current,
            recoveryOnly: r.frozen,
            quoting: holdsFunds(r),
          }),
          "old version read",
          QUOTE_READ_MS,
        ),
        "balance.unread",
        `old version read for ${source.portal}`,
      )
      if (found?.held) writes.push({ source, held: found.held })
      if (found?.quote) quotes.set(portal, found.quote)
      if (!found || found.unread) holdingsUnread = true
      if (found ? found.quoteFailed : holdsFunds(r)) quoteFailed = true
    }
    return { quotes, prices, quoteFailed, holdingsUnread, writes }
  }
  const registration = async (): Promise<CheckReads["registration"]> => {
    if (residuals.some((r) => r.incomplete)) return undefined
    const needed = await settle(
      read(reads.registration(handle, current), "registration check", REGISTRATION_READ_MS),
      "unknown",
      "registration check",
    )
    return needed === undefined ? { failed: true } : { needed }
  }
  // A named account the rail still holds is finishing an upgrade, unless this browser registered it.
  const finishing = async (
    asked: CheckReads["registration"],
  ): Promise<CheckReads["registration"]> => {
    if (!asked || "failed" in asked || asked.needed) return asked
    // The rail polls itself until its answer is final, so a wake reads it without reloading it.
    const rail = await within(reads.rail.read(signal), "sponsored rail", {
      ms: RAIL_READ_MS,
      signal,
    })
    // A failed read fails the run, whose backoff retry reads the rail's next poll.
    if (rail && rail.pending === "read-error")
      throw new WalletError("unknown", "the sponsored rail could not be read")
    if (!rail || !handle) return asked
    const here = await settle(
      within(reads.registeredHere(owner), "registrations", { ms: REGISTERED_HERE_READ_MS, signal }),
      "unknown",
      "registrations read",
    )
    return here === undefined ? { failed: true } : { needed: false, finishing: !here }
  }
  const [quoted, asked] = await Promise.all([quoteAll(), registration()])
  // Funds to move come first: only a scan that quotes none asks whether the registration finishes.
  const moves = [...quoted.quotes.values()].some((q) => q.movable > 0n)
  return { scan, ...quoted, registration: moves ? asked : await finishing(asked) }
}
