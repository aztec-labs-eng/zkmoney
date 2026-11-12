// The upgrade check's Tasks on a runtime over a session's real stores, each remote read faked.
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
  type Service,
  type ServiceState,
} from "@obsidion/front-core"
import type { AccountRecordState, ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { vi } from "vitest"
import { upgradeVerdict } from "../../src/features/actionGate"
import type { HistoricResidualSummary } from "../../src/features/migration/historicResiduals"
import type { OldVersionAsk, OldVersionRead } from "../../src/features/migration/oldVersionReads"
import type { ResidualScan } from "../../src/features/migration/residualProbe"
import { upgradeChecking, type UpgradeReads } from "../../src/features/migration/upgradeCheck"
import { upgradeReads } from "../../src/features/migration/upgradeReads"
import type { RegistrationPending } from "../../src/features/registration/registrationRail"
import { upgradeLockNow } from "../../src/features/migration/upgradeLock"
import { NO_RUN } from "../../src/features/migration/upgradeState"
import type { Session } from "../../src/session/session"
import { openTestSession } from "./session"

export const ACCOUNT = "0xabc"
export const OTHER = "0xdef"
const current = { portal: "0x" + "aa".repeat(20) } as OxideEnvTuple
export const scan = (probeIncomplete = false) =>
  ({
    current,
    historic: [],
    residuals: probeIncomplete ? [{ incomplete: true }] : [],
    destinations: new Map(),
    pendingWithdrawals: 0,
    chainTimeUnknown: false,
  } as unknown as ResidualScan)
export const never = () => new Promise<ResidualScan>(() => {})
/** The mount's facts once it read the saved runs and found nothing of its own. */
export const SETTLED = { ...NO_RUN, recordChecked: true }
/** The same, on the metadata flow. */
export const FLOW = { ...SETTLED, metadataFlow: true }
const flowCurrent = { ...current, accountMetadataRegistry: "0x" + "56".repeat(20) }
/** A frozen old version holding `balance`. */
export const old = (byte: string, over: Partial<HistoricResidualSummary> = {}) =>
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
export const onFlow = (residuals: HistoricResidualSummary[], destinations = new Map()) =>
  ({
    current: flowCurrent,
    historic: residuals.map((r) => r.tuple),
    residuals,
    destinations,
    pendingWithdrawals: 0,
    chainTimeUnknown: false,
  } as unknown as ResidualScan)
/** An old version's read: it holds `movable`, all of which a run moves. */
export const quoted = (movable: bigint): OldVersionRead => ({
  held: { amount: movable, anchor: 1 },
  unread: false,
  quote: { movable, stranded: 0n, waiting: 0n },
  quoteFailed: false,
})
export const hung = <T>() => new Promise<T>(() => {})
/** An account Service that goes down and comes back with the same account. */
export function toggled() {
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
/** Stops every runtime `boot` started. */
export const stopChecks = () => {
  for (const stop of stops.splice(0)) stop()
}
export const flush = () => vi.advanceTimersByTimeAsync(0)

/** The check's stores and Tasks on a runtime over `session`'s stores; `load` answers each probe. */
export function boot(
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
    /** The account's name; `taga` by default. */
    handle?: string
    /** The sponsored rail; by default the account rides it. */
    rail?: () => Promise<RegistrationPending | false>
    /** By default, the session's registrations. */
    registeredHere?: UpgradeReads["registeredHere"]
    /** The account's L1 record; by default it names no account. */
    record?: () => Promise<AccountRecordState>
  } = {},
) {
  const session = over.session ?? openTestSession()
  const handle = memoryStore("handle" in over ? over.handle : "taga")
  const signals: AbortSignal[] = []
  const quotes: OldVersionAsk[] = []
  const registrations: AbortSignal[] = []
  const rails: AbortSignal[] = []
  const records: AbortSignal[] = []
  const progress: number[] = []
  const marked: ResidualScan[] = []
  const balances = createBalanceStore({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  const wired = upgradeReads(session, balances, {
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
    rail: session.page.query<[], RegistrationPending | false>("sponsoredRail", {
      load: (signal) => {
        rails.push(signal)
        return (over.rail ?? (async () => false))()
      },
    })(),
    record: session.page.query<[], AccountRecordState>("metadataRecordState", {
      load: (signal) => {
        records.push(signal)
        return (over.record ?? (async () => "none"))()
      },
    }),
  })
  const { checks, run, status, tasks } = upgradeChecking({
    ...wired,
    registeredHere: over.registeredHere ?? wired.registeredHere,
    sharePrice: over.sharePrice ?? (async () => 12n * 10n ** 17n),
    writeHoldings: over.writeHoldings ?? wired.writeHoldings,
    progress: (done) => void progress.push(done),
    marks: {
      ...wired.marks,
      destinations: (s) => {
        marked.push(s)
        wired.marks.destinations(s)
      },
    },
    readLock: over.read ?? wired.readLock,
    releaseLock: over.release ?? wired.releaseLock,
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
    rail: wired.rail,
    rails,
    records,
    progress,
    marked,
    held,
    verdict,
    wake: () => runtime.wake(tasks!.upgradeCheck),
    check: () => checks.view.get().check,
  }
}
