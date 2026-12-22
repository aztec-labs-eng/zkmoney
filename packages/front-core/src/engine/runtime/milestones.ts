import { TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS } from "../transfers/transferEvents"
import { logger } from "../../utils/logger"
import type { CatchUp } from "../store/catchUp"
import { liveStore } from "../store/liveStore"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"

export const BOOT_WAIT_MS = TRANSFER_SCAN_CATCH_UP_TIMEOUT_MS
export const DEPOSITS_WAIT_MS = 60_000
export const BALANCE_SYNC_WAIT_MS = 180_000
export const HISTORY_WAIT_MS = 60_000

export type MarkedMilestone =
  | "firstBalance"
  | "depositsReplayed"
  | "movesReplayed"
  | "oldVersionsRead"
  | "historyAtHead"

export type Milestone = MarkedMilestone | "settled"

export type Wait = number | true | { ms?: number; whenCatchingUp: number }

const BOUNDS: Record<Milestone, number> = {
  firstBalance: BOOT_WAIT_MS,
  depositsReplayed: DEPOSITS_WAIT_MS,
  movesReplayed: DEPOSITS_WAIT_MS,
  oldVersionsRead: BALANCE_SYNC_WAIT_MS,
  historyAtHead: HISTORY_WAIT_MS,
  settled: BOOT_WAIT_MS + DEPOSITS_WAIT_MS,
}

export type After = Partial<Record<Milestone, Wait>>

type Units = { done: number; total: number }

export interface MilestoneState {
  at: Partial<Record<MarkedMilestone, number>>
  syncOpenedAt?: number
  depositsWaitEnded: boolean
  syncWaitEnded: boolean
  deposits?: Units
  oldVersions?: Units
  shown?: number
}

export interface BalanceSync {
  syncing: boolean
  progress: number | null
}

export interface Milestones {
  readonly sync: ReadonlyStore<BalanceSync>
  mark(milestone: MarkedMilestone): void
  progress(of: "deposits" | "oldVersions", done: number, total: number): void
  reached(milestone: Milestone): boolean
  after(after: After, signal?: AbortSignal): Promise<boolean>
  passed(after: After): ReadonlyStore<boolean>
  stop(): void
}

const marked = (s: MilestoneState, m: MarkedMilestone) => s.at[m] !== undefined

const settled = (s: MilestoneState) =>
  marked(s, "firstBalance") &&
  ((marked(s, "depositsReplayed") && marked(s, "movesReplayed")) || s.depositsWaitEnded)

const has = (s: MilestoneState, m: Milestone) => (m === "settled" ? settled(s) : marked(s, m))

export function selectSync(s: MilestoneState): BalanceSync {
  const replayed =
    has(s, "depositsReplayed") && has(s, "movesReplayed") && has(s, "oldVersionsRead")
  const syncing = s.syncOpenedAt !== undefined && !s.syncWaitEnded && !(settled(s) && replayed)
  const deposits = s.deposits ?? { done: 0, total: 1 }
  const old = s.oldVersions ?? { done: 0, total: 1 }
  const known = !!s.deposits?.total || !!s.oldVersions?.total
  const share = (deposits.done + old.done) / (deposits.total + old.total)
  return { syncing, progress: syncing && known ? Math.max(share, s.shown ?? 0) : null }
}

export function createMilestones(deps: {
  catchUp: CatchUp
  sinceLoad: () => number
  waits?: Partial<{ boot: number; deposits: number; sync: number }>
}): Milestones {
  const now = deps.sinceLoad
  const waits = { boot: BOOT_WAIT_MS, deposits: DEPOSITS_WAIT_MS, sync: BALANCE_SYNC_WAIT_MS }
  Object.assign(waits, deps.waits)
  const state = memoryStore<MilestoneState>({
    at: {},
    depositsWaitEnded: false,
    syncWaitEnded: false,
  })
  const ended = new AbortController()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let hold: (() => void) | undefined
  let unwatch = () => {}

  const write = (change: (s: MilestoneState) => MilestoneState) => {
    if (ended.signal.aborted) return
    const before = state.get()
    state.update((s) => {
      const next = change(s)
      return { ...next, shown: selectSync(next).progress ?? next.shown }
    })
    const s = state.get()
    for (const [m, at] of Object.entries(s.at))
      if (!marked(before, m as MarkedMilestone)) logger.log(`[boot] ${m} at ${Math.round(at)}ms`)
    if (!settled(before) && settled(s)) {
      unwatch()
      logger.log(`[boot] balance settled at ${Math.round(now())}ms`)
    }
    if (hold && !selectSync(s).syncing) hold = void hold()
  }
  const later = (ms: number, change: (s: MilestoneState) => MilestoneState) =>
    timers.add(setTimeout(() => write(change), ms))

  const onCatchUp = () => {
    const s = state.get()
    if (!deps.catchUp.status.get() || s.syncOpenedAt !== undefined || settled(s)) return
    hold = deps.catchUp.begin()
    write((s) => ({ ...s, syncOpenedAt: now() }))
    logger.log(`[boot] sync opened at ${Math.round(now())}ms`)
    later(2 * waits.boot, (s) => (has(s, "firstBalance") ? s : { ...s, syncWaitEnded: true }))
  }
  unwatch = deps.catchUp.status.subscribe(onCatchUp)
  onCatchUp()

  function mark(m: MarkedMilestone): void {
    if (has(state.get(), m)) return
    write((s) => {
      const at = { ...s.at, [m]: now() }
      if (m === "firstBalance" && s.syncOpenedAt === undefined) at.movesReplayed = at.firstBalance
      const deposits = s.deposits?.total ?? 0
      const old = s.oldVersions?.total ?? 0
      if (m === "depositsReplayed") s = { ...s, deposits: { done: deposits, total: deposits } }
      if (m === "oldVersionsRead") s = { ...s, oldVersions: { done: old, total: old } }
      return { ...s, at }
    })
    if (m !== "firstBalance") return
    later(waits.deposits, (s) => ({ ...s, depositsWaitEnded: true }))
    later(waits.sync, (s) => ({ ...s, syncWaitEnded: true }))
  }

  const reachedWithin = (m: Milestone, ms: number, signal: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      if (has(state.get(), m) || signal.aborted) return resolve(!signal.aborted)
      const end = (value: boolean) => {
        clearTimeout(timer)
        off()
        signal.removeEventListener("abort", aborted)
        resolve(value)
      }
      const aborted = () => end(false)
      const timer = setTimeout(() => end(true), ms)
      const off = state.subscribe(() => has(state.get(), m) && end(true))
      signal.addEventListener("abort", aborted)
    })

  async function after(steps: After, signal?: AbortSignal): Promise<boolean> {
    const stop = new AbortController()
    const abort = () => stop.abort()
    const sources = [signal, ended.signal]
    for (const s of sources) s?.addEventListener("abort", abort)
    if (sources.some((s) => s?.aborted)) abort()
    try {
      await Promise.resolve()
      for (const [m, wait] of Object.entries(steps) as [Milestone, Wait][]) {
        const catchingUp = state.get().syncOpenedAt !== undefined
        const bound = wait === true ? BOUNDS[m] : wait
        const ms =
          typeof bound === "number"
            ? bound
            : catchingUp
            ? bound.whenCatchingUp
            : bound.ms ?? BOUNDS[m]
        if (!(await reachedWithin(m, ms, stop.signal))) return false
      }
      return !stop.signal.aborted
    } finally {
      for (const s of sources) s?.removeEventListener("abort", abort)
    }
  }

  return {
    sync: derived(
      [state.readonly],
      selectSync,
      (a, b) => a.syncing === b.syncing && a.progress === b.progress,
    ),
    mark,
    progress(of, done, total) {
      const s = state.get()
      if (of === "deposits" ? !selectSync(s).syncing : has(s, "oldVersionsRead")) return
      write((s) => ({ ...s, [of]: { done, total } }))
    },
    reached: (m) => has(state.get(), m),
    after,
    passed: (wait) =>
      liveStore(
        Object.keys(wait).every((m) => has(state.get(), m as Milestone)),
        {
          whileSubscribed: (set) => {
            const unsubscribed = new AbortController()
            void after(wait, unsubscribed.signal).then((over) => over && set(true))
            return () => unsubscribed.abort()
          },
        },
      ),
    stop() {
      ended.abort()
      unwatch()
      for (const timer of timers) clearTimeout(timer)
      hold = void hold?.()
    },
  }
}
