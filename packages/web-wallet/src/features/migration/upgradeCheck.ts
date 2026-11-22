/**
 * The upgrade check: whether the account still holds funds on old versions, read by **Tasks** with
 * every wait bounded. Its record changes only through `upgradeCheckTransition`.
 */
import {
  derived,
  memoryStore,
  task,
  within,
  type Backoff,
  type Query,
  type ReadonlyStore,
  type Service,
} from "@obsidion/front-core"
import { toFailure, WalletError, type Failure } from "@obsidion/core/errors"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { FREEZE_POLL_MS } from "./freezeWatch"
import type { ResidualScan } from "./residualProbe"
import { NO_RUN, sameStatus, selectUpgradeStatus, upgradeFacts } from "./upgradeState"

export const LOCK_READ_MS = 10_000
export const PROBE_READ_MS = 60_000
/** A check with no answer by then reads failed, an unreadable manifest's quiet retries included. */
export const CHECK_RUN_MS = 120_000
const CHECK_BACKOFF: Backoff = { baseMs: 5_000, maxMs: FREEZE_POLL_MS }
const LOCK_BACKOFF: Backoff = { baseMs: 2_000, maxMs: 12_000 }

export interface UpgradeCheckAnswer {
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
}

export type UpgradeCheckEvent =
  | { type: "begin"; run: number; at: number; woken: boolean; handle: string | undefined }
  | { type: "answer"; run: number; scan: ResidualScan }
  /** `quiet`: the manifest could not be read, which retries unseen until `CHECK_RUN_MS`. */
  | { type: "fail"; run: number; at: number; failure: Failure; quiet: boolean }
  | { type: "lock"; failure?: Failure }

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
  const c = record.check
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
  if (e.type === "answer") {
    const answer = { probeIncomplete: e.scan.residuals.some((r) => r.incomplete) }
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
  const apply = (e: UpgradeCheckEvent) => {
    const next = upgradeCheckTransition(store.get(), e)
    if (next) store.set(next)
  }
  return {
    view: store.readonly,
    /** Starts a run, and returns the id its answer or failure carries; none when refused. */
    begin(at: number, woken: boolean, handle: string | undefined): number | undefined {
      const run = (store.get().check?.run ?? 0) + 1
      apply({ type: "begin", run, at, woken, handle })
      return store.get().check?.run === run ? run : undefined
    },
    answer: (run: number, scan: ResidualScan) => apply({ type: "answer", run, scan }),
    fail: (run: number, at: number, failure: Failure, quiet: boolean) =>
      apply({ type: "fail", run, at, failure, quiet }),
    lock: (failure?: Failure) => apply({ type: "lock", failure }),
  }
}

/** What the check's **Tasks** read and write outside its record. */
export interface UpgradeReads {
  wallet: Service<ObsidionWallet>
  account: Service<ObsidionAccount>
  /** The account's name: the probe reads its registration addresses. */
  handle: ReadonlyStore<string | undefined>
  probe: Query<[handle: string | undefined], ResidualScan>
  /** Home's legacy marks (ZKM-1625). */
  marks: { destinations(scan: ResidualScan): void; holdingsRead(account: string): void }
  readLock: (account: string) => Promise<void>
  releaseLock: (account: string) => Promise<void>
  now: () => number
}

/**
 * The check's record, the run's facts the migration mount writes (ZKM-1625), the status over both,
 * and, given what they read, the **Tasks** that read the check and the lock.
 */
export function upgradeChecking(reads?: UpgradeReads) {
  const checks = createUpgradeChecks()
  const run = memoryStore(NO_RUN)
  const status = derived(
    [checks.view, run],
    (record, mount) => selectUpgradeStatus(upgradeFacts(record, mount)).status,
    sameStatus,
  )
  const address = (account: ObsidionAccount) => account.getAddress().toString()
  const tasks = reads && {
    /** Probes the account's old versions after the first balance, within its bounds. */
    upgradeCheck: task("upgradeCheck", {
      needs: { wallet: reads.wallet, account: reads.account },
      on: { handle: reads.handle },
      // The probe of old versions waits for the v6 balance.
      after: { firstBalance: true },
      every: "once",
      backoff: CHECK_BACKOFF,
      run: async ({ account, handle, signal, woken }) => {
        const id = checks.begin(reads.now(), woken, handle)
        if (id === undefined) return
        try {
          const scan = await within(
            (async () => {
              const entry = reads.probe(handle)
              // A wake reads anew; a backoff retry joins the load in flight.
              if (woken) entry.refresh()
              return within(entry.read(signal), "residual probe", { ms: PROBE_READ_MS, signal })
            })(),
            "upgrade check",
            { ms: CHECK_RUN_MS, signal },
          )
          if (signal.aborted) return
          reads.marks.destinations(scan)
          if (!scan.current.accountMetadataRegistry) reads.marks.holdingsRead(address(account))
          checks.answer(id, scan)
        } catch (e) {
          if (!signal.aborted)
            checks.fail(
              id,
              reads.now(),
              toFailure(e),
              e instanceof WalletError && e.code === "migration.manifestUnavailable",
            )
          throw e
        }
      },
    }),
    /** Reads the account's upgrade lock as soon as the account is up. */
    upgradeLockRead: task("upgradeLockRead", {
      needs: { account: reads.account },
      every: "once",
      backoff: LOCK_BACKOFF,
      run: async ({ account, signal }) => {
        try {
          await within(reads.readLock(address(account)), "upgrade lock read", {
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
    /** Releases the account's upgrade lock each time the upgrade reads `none`. */
    upgradeLockRelease: task("upgradeLockRelease", {
      needs: { account: reads.account },
      when: derived([status], (s) => s.state === "none"),
      on: { status },
      every: "once",
      backoff: LOCK_BACKOFF,
      run: ({ account, signal }) =>
        within(reads.releaseLock(address(account)), "upgrade lock release", {
          ms: LOCK_READ_MS,
          signal,
        }),
    }),
  }
  return { checks, run, status, tasks }
}
