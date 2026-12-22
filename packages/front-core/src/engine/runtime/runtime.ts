import type { Pace } from "@obsidion/core/cadence"
import { logger } from "../../utils/logger"
import type { Database } from "../store/database"
import { bestEffort, WalletError } from "../errors"
import type { After, Milestone, Milestones } from "./milestones"
import type { Backoff, Input, Service } from "./service"
import type { ReadonlyStore } from "../store/store"

const LOGGED_RUN_MS = 200

export type Need = Service<unknown>
export type Needs = Record<string, Need>

export type Ons = Record<string, ReadonlyStore<unknown>>

export type Ready<N extends Needs> = { [K in keyof N]: N[K] extends Input<infer V> ? V : never }
export type OnValues<O extends Ons> = {
  [K in keyof O]: O[K] extends ReadonlyStore<infer V> ? V : never
}

export interface RunBase {
  signal: AbortSignal
  woken: boolean
  wake(task: Task): Promise<void>
  reached(milestone: Milestone): boolean
}

export type RunCtx<N extends Needs, O extends Ons = Record<never, never>> = Ready<N> &
  OnValues<O> &
  RunBase

interface SpecBase<N extends Needs> {
  needs: N
  when?: ReadonlyStore<boolean>
  after?: After
  backoff?: TaskBackoff
}

export interface TaskBackoff extends Backoff {
  tries?: number
  giveUp?(error: unknown): void
}

export interface OnceSpec<N extends Needs, O extends Ons> extends SpecBase<N> {
  every: "once"
  on?: O
  whenHidden?: never
  run(ctx: RunCtx<N, O>): Promise<void>
}

export interface PeriodicSpec<N extends Needs, O extends Ons> extends SpecBase<N> {
  every: number | ReadonlyStore<number>
  on?: never
  whenHidden?: "pause" | number
  run(ctx: RunCtx<N, O>): Promise<void | { nextMs: number }>
}

export type TaskSpec<N extends Needs, O extends Ons = Record<never, never>> =
  | OnceSpec<N, O>
  | PeriodicSpec<N, O>

export interface Task {
  readonly name: string
}

class SpecifiedTask implements Task {
  readonly name: string
  readonly spec: TaskSpec<Needs, Ons>

  constructor(name: string, spec: TaskSpec<Needs, Ons>) {
    this.name = name
    this.spec = spec
  }
}

export function task<const N extends Needs, const O extends Ons = Record<never, never>>(
  name: string,
  spec: TaskSpec<N, O>,
): Task {
  return new SpecifiedTask(name, spec as unknown as TaskSpec<Needs, Ons>)
}

export interface RuntimeDeps {
  db: Database
  milestones: Pick<Milestones, "after" | "reached">
  visible: ReadonlyStore<boolean>
  pace: Pick<Pace, "after" | "mark">
  now: () => number
  sinceLoad: () => number
}

export interface Runtime {
  wake(task: Task): Promise<void>
  stop(): void
}

interface Slot {
  task: Task
  spec: TaskSpec<Needs, Ons>
  gated: boolean
  held: boolean
  values?: unknown[]
  ons?: unknown[]
  done: boolean
  failures: number
  retryAt?: number
  run?: AbortController
  rerun: boolean
  onChanged: boolean
  woken: boolean
  cancel?: () => void
  follows?: { endedAt: number; since: number }
  waiters: (() => void)[]
}

const backoffKey = (name: string) => `runtime/backoff/${name}`

const settleWaiters = (slot: Slot) => {
  for (const resolve of slot.waiters.splice(0)) resolve()
}

const needValues = ({ spec }: Slot): unknown[] | undefined => {
  const states = Object.values(spec.needs).map((r) => r.get())
  return states.every((s) => s.status === "ready")
    ? states.map((s) => (s as { value: unknown }).value)
    : undefined
}

const allowed = ({ spec }: Slot) => spec.when?.get() ?? true

const gates = ({ spec }: Slot): ReadonlyStore<unknown>[] => [
  ...Object.values(spec.needs),
  ...(spec.when ? [spec.when] : []),
]

const onValues = ({ spec }: Slot): unknown[] => Object.values(spec.on ?? {}).map((s) => s.get())

const sameValues = (a: unknown[], b: unknown[]) => a.every((v, i) => Object.is(v, b[i]))

const interval = (every: number | ReadonlyStore<number>) =>
  typeof every === "number" ? every : every.get()

const paced = ({ spec }: Slot) => spec.every !== "once" && typeof spec.whenHidden === "number"

export function within<T>(
  work: Promise<T>,
  label: string,
  { ms, signal }: { ms?: number; signal?: AbortSignal },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const end = (settle: () => void) => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", aborted)
      settle()
    }
    const aborted = () => end(() => reject(new WalletError("aborted", `${label} aborted`)))
    const timedOut = () =>
      end(() => reject(new WalletError("timeout", `${label} timed out after ${ms}ms`)))
    const spent = ms !== undefined && ms <= 0
    const timer = ms === undefined || spent ? undefined : setTimeout(timedOut, ms)
    work.then(
      (value) => end(() => resolve(value)),
      (err: unknown) => end(() => reject(err)),
    )
    if (signal?.aborted) return aborted()
    if (spent) return timedOut()
    signal?.addEventListener("abort", aborted)
  })
}

export function startRuntime(tasks: readonly Task[], deps: RuntimeDeps): Runtime {
  let stopped = false
  const ended = new AbortController()
  const slots = new Map<Task, Slot>(
    tasks.map((task) => {
      if (!(task instanceof SpecifiedTask))
        throw new WalletError("invariant", `runtime: ${task.name} is not a task`)
      const { spec } = task
      const flags = {
        gated: false,
        held: false,
        done: false,
        rerun: false,
        onChanged: false,
        woken: true,
      }
      return [task, { task, spec, ...flags, failures: 0, waiters: [] }]
    }),
  )
  let shown = deps.visible.get()

  const holds = (slot: Slot) =>
    allowed(slot) &&
    needValues(slot) !== undefined &&
    (slot.spec.every === "once" || paced(slot) || shown)

  const schedule = (slot: Slot, ms: number | undefined, cadence = false, since?: number) => {
    slot.cancel?.()
    slot.cancel = slot.follows = undefined
    if (ms === undefined) return
    if (cadence) {
      slot.cancel = deps.pace.after(ms, () => go(slot, false), since)
      return
    }
    const timer = setTimeout(() => go(slot, false), ms)
    slot.cancel = () => clearTimeout(timer)
  }

  const settle = (
    slot: Slot,
    failed: boolean,
    next: number | undefined,
  ): [number | undefined, boolean] => {
    const { spec, task } = slot
    const tries = spec.backoff?.tries
    if (failed && spec.backoff && (tries === undefined || slot.failures + 1 < tries)) {
      slot.failures++
      const delay = Math.min(spec.backoff.baseMs * 2 ** (slot.failures - 1), spec.backoff.maxMs)
      slot.retryAt = deps.now() + delay
      const saved = `${slot.failures} ${slot.retryAt}`
      void bestEffort(
        "unknown",
        deps.db.write(async (w) => w.put(backoffKey(task.name), saved)),
      )
      return [delay, false]
    }
    if (slot.failures > 0)
      void bestEffort(
        "unknown",
        deps.db.write(async (w) => w.remove(backoffKey(task.name))),
      )
    slot.failures = 0
    slot.retryAt = undefined
    if (spec.every === "once") {
      slot.done = !failed
      return [undefined, false]
    }
    const delay =
      shown || typeof spec.whenHidden !== "number"
        ? next ?? interval(spec.every)
        : Math.max(next ?? 0, spec.whenHidden)
    return [delay, !failed]
  }

  const execute = async (slot: Slot) => {
    const { spec, task } = slot
    const values = needValues(slot)
    if (!values) return
    slot.values = values
    const ons = (slot.ons = onValues(slot))
    schedule(slot, undefined)
    const began = deps.pace.mark()
    const run = (slot.run = new AbortController())
    const waiters = slot.waiters.splice(0)
    const release = () => {
      for (const resolve of waiters.splice(0)) resolve()
    }
    run.signal.addEventListener("abort", release)
    const ready = {
      ...Object.fromEntries(Object.keys(spec.needs).map((key, i) => [key, values[i]])),
      ...Object.fromEntries(Object.keys(spec.on ?? {}).map((key, i) => [key, ons[i]])),
    }
    let failed = false
    let error: unknown
    let next: number | undefined
    const startedAt = deps.sinceLoad()
    try {
      const result = await spec.run({
        ...ready,
        signal: run.signal,
        woken: slot.woken,
        wake,
        reached: (m) => deps.milestones.reached(m),
      })
      next = result?.nextMs
    } catch (e) {
      failed = !run.signal.aborted
      error = e
      if (failed) logger.warn(`[runtime] ${task.name} failed:`, e)
    }
    const endedAt = deps.sinceLoad()
    if (endedAt - startedAt >= LOGGED_RUN_MS) {
      const how = run.signal.aborted ? "aborted" : failed ? "failed" : "ok"
      logger.log(
        `[runtime] ${task.name} ran ${Math.round(startedAt)}-${Math.round(endedAt)}ms ${how}`,
      )
    }
    slot.run = undefined
    release()
    if (stopped) return
    const [delay, cadence] = run.signal.aborted ? [undefined, false] : settle(slot, failed, next)
    if (failed && spec.backoff?.tries !== undefined && slot.failures === 0)
      spec.backoff.giveUp?.(error)
    const again = slot.rerun || (slot.onChanged && !failed)
    slot.rerun = slot.onChanged = false
    if (!holds(slot)) return
    if (again) return go(slot)
    schedule(slot, delay, cadence, began)
    if (cadence && next === undefined && shown && typeof spec.every === "object")
      slot.follows = { endedAt: deps.now(), since: began }
  }

  const go = (slot: Slot, woken = true) => {
    if (stopped || !slot.gated) return
    if (slot.run) {
      slot.rerun = true
      return
    }
    slot.woken = woken
    if (holds(slot)) void execute(slot)
  }

  const resume = (slot: Slot) => {
    const wait = (slot.retryAt ?? 0) - deps.now()
    if (wait > 0) schedule(slot, wait)
    else go(slot)
  }

  const pause = (slot: Slot) => {
    schedule(slot, undefined)
    slot.run?.abort()
    settleWaiters(slot)
  }

  const needsReady = (slot: Slot) =>
    new Promise<void>((resolve) => {
      let offs: (() => void)[] = []
      const check = () => {
        if (!stopped && !(allowed(slot) && needValues(slot))) return
        for (const off of offs) off()
        ended.signal.removeEventListener("abort", check)
        resolve()
      }
      offs = gates(slot).map((input) => input.subscribe(check))
      ended.signal.addEventListener("abort", check)
      check()
    })

  const gate = async (slot: Slot) => {
    const { spec, task } = slot
    await needsReady(slot)
    if (!(await (spec.after ? deps.milestones.after(spec.after, ended.signal) : true))) return
    const saved =
      !stopped &&
      (await bestEffort(
        "unknown",
        deps.db.write((w) => w.get(backoffKey(task.name))),
      ))
    if (stopped) return
    slot.gated = true
    slot.held = holds(slot)
    if (!slot.held) settleWaiters(slot)
    const [failures, retryAt] = (saved || "").split(" ")
    if (Number(failures) > 0) {
      slot.failures = Number(failures)
      slot.retryAt = Number(retryAt)
    }
    resume(slot)
  }

  const onNeeds = (slot: Slot) => {
    if (stopped || !slot.gated) return
    const held = holds(slot)
    const values = held ? needValues(slot) : undefined
    const replaced = !!values && !!slot.values && !sameValues(values, slot.values)
    if (held === slot.held && !replaced) return
    slot.held = held
    if (!held) return pause(slot)
    if (replaced) {
      slot.values = undefined
      slot.done = false
      slot.run?.abort()
    } else if (slot.ons && !sameValues(onValues(slot), slot.ons)) slot.done = false
    if (!slot.done) resume(slot)
  }

  const onStore = (slot: Slot) => {
    if (stopped || !slot.gated || !slot.held) return
    if (slot.run && !slot.run.signal.aborted) {
      slot.onChanged = true
      return
    }
    if (slot.ons && sameValues(onValues(slot), slot.ons)) return
    slot.done = false
    resume(slot)
  }

  const onInterval = (slot: Slot) => {
    const { follows, spec } = slot
    if (stopped || !follows || !shown || spec.every === "once") return
    const left = interval(spec.every) - (deps.now() - follows.endedAt)
    schedule(slot, Math.max(0, left), true, follows.since)
    slot.follows = follows
  }

  const onVisibility = () => {
    const now = deps.visible.get()
    if (now === shown) return
    shown = now
    for (const slot of slots.values()) {
      if (!slot.gated) continue
      const held = holds(slot)
      if (held !== slot.held) {
        slot.held = held
        if (held) go(slot)
        else pause(slot)
      } else if (held && shown && paced(slot) && !slot.run) go(slot)
    }
  }

  const offs = [deps.visible.subscribe(onVisibility)]
  for (const slot of slots.values()) {
    for (const input of gates(slot)) offs.push(input.subscribe(() => onNeeds(slot)))
    for (const store of Object.values(slot.spec.on ?? {}))
      offs.push(store.subscribe(() => onStore(slot)))
    const { every } = slot.spec
    if (typeof every === "object") offs.push(every.subscribe(() => onInterval(slot)))
    void gate(slot)
  }

  function wake(task: Task): Promise<void> {
    const slot = slots.get(task)
    if (!slot || stopped) return Promise.resolve()
    if (!holds(slot)) return Promise.resolve()
    const ran = new Promise<void>((resolve) => slot.waiters.push(resolve))
    schedule(slot, undefined)
    go(slot)
    return ran
  }

  return {
    wake,
    stop() {
      if (stopped) return
      stopped = true
      ended.abort()
      for (const off of offs) off()
      for (const slot of slots.values()) pause(slot)
    },
  }
}
