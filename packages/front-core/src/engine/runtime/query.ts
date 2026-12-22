import type { Pace } from "@obsidion/core/cadence"
import { logger } from "../../utils/logger"
import { WalletError } from "../errors"
import type { Backoff, Input, Values } from "./service"
import { subscribedStore } from "../store/liveStore"
import { memoryStore, type ReadonlyStore } from "../store/store"

interface Held {
  refreshing: boolean
  error?: unknown
  gaveUp?: true
}

export type QueryState<T> =
  | (Held & { status: "pending" })
  | (Held & { status: "ready"; value: T })
  | (Held & { status: "failed"; error: unknown })

export interface QueryEntry<T> extends ReadonlyStore<QueryState<T>> {
  readonly name: string
  read(signal?: AbortSignal): Promise<T>
  refresh(): void
}

type Freshness = { stale?: number; poll?: never } | { poll: number; stale?: never }

type SpecBase<T> = Freshness & {
  when?: ReadonlyStore<boolean>
  final?: (value: T) => boolean
  retry?: Backoff & { tries?: number }
}

export type QuerySpec<A extends unknown[], T> = SpecBase<T> & {
  needs?: never
  load: (...args: [...A, AbortSignal]) => Promise<T>
}

export type QueryNeeds = Record<string, Input<unknown>>

export type NeedingQuerySpec<A extends unknown[], T, N extends QueryNeeds> = SpecBase<T> & {
  needs: N
  load: (...args: [...A, AbortSignal, Values<N>]) => Promise<T>
}

export interface QueryDeps {
  pace: Pick<Pace, "after" | "mark">
  visible: ReadonlyStore<boolean>
  now: () => number
}

export type Query<A extends unknown[], T> = (...args: A) => QueryEntry<T>

export const UNREAD: ReadonlyStore<QueryState<never>> = memoryStore<QueryState<never>>({
  status: "pending",
  refreshing: false,
}).readonly

const HEX = /^0x[0-9a-f]*$/i

export function queryKey(args: readonly unknown[]): string {
  const part = (v: unknown): string => {
    if (typeof v === "bigint") return `${v}n`
    if (typeof v === "string") return JSON.stringify(HEX.test(v) ? v.toLowerCase() : v)
    if (typeof v === "number" || typeof v === "boolean" || v === undefined) return String(v)
    if (v === null) return "null"
    if (Array.isArray(v)) return `[${v.map(part).join(",")}]`
    if (typeof v === "object") {
      if (v.toString !== Object.prototype.toString) return part(String(v))
      const fields = Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))
      return `{${fields.map(([k, field]) => `${JSON.stringify(k)}:${part(field)}`).join(",")}}`
    }
    throw new WalletError("invariant", `query key: a ${typeof v} is no key`)
  }
  return part(args)
}

export interface QueryFactory {
  <A extends unknown[], T>(name: string, spec: QuerySpec<A, T>): Query<A, T>
  <A extends unknown[], T, N extends QueryNeeds>(
    name: string,
    spec: NeedingQuerySpec<A, T, N>,
  ): Query<A, T>
}

export function queries({ pace, visible, now }: QueryDeps): QueryFactory {
  return function query<A extends unknown[], T>(
    name: string,
    spec: QuerySpec<A, T> | NeedingQuerySpec<A, T, QueryNeeds>,
  ): Query<A, T> {
    const entries = new Map<string, QueryEntry<T>>()
    const backoff = spec.retry
    const maxAge = spec.poll ?? spec.stale
    const needs = Object.entries(spec.needs ?? {})
    const gates: ReadonlyStore<unknown>[] = [
      ...needs.map(([, need]) => need),
      ...(spec.when ? [spec.when] : []),
    ]
    const gateValues = (): unknown[] | undefined => {
      if (spec.when && !spec.when.get()) return undefined
      const states = needs.map(([, need]) => need.get())
      return states.every((s) => s.status === "ready")
        ? states.map((s) => (s as { value: unknown }).value)
        : undefined
    }
    return (...args) => {
      const key = queryKey(args)
      let entry = entries.get(key)
      if (!entry)
        entries.set(key, (entry = createEntry(args.length ? `${name}:${key}` : name, args)))
      return entry
    }

    function createEntry(entryName: string, args: A): QueryEntry<T> {
      const state = subscribedStore<QueryState<T>>({ status: "pending", refreshing: false }, () => {
        subscribed = true
        onSubscribed()
        return onUnsubscribed
      })
      const waiters = new Set<(ok: boolean, result: unknown) => void>()
      let run: AbortController | undefined
      let loadedAt = 0
      let loadedSince: number | undefined
      let refreshed = false
      let subscribed = false
      let failures = 0
      let dueAt: number | undefined
      let retryTimer: ReturnType<typeof setTimeout> | undefined
      let cancelPoll: (() => void) | undefined
      let offVisible: (() => void) | undefined
      let offGates: (() => void) | undefined
      let runValues: unknown[] | undefined

      const done = (s: QueryState<T>) => s.status === "ready" && spec.final?.(s.value) === true
      const fresh = (s: QueryState<T>) =>
        s.status === "ready" &&
        !refreshed &&
        (done(s) || (dueAt === undefined && now() - loadedAt < (maxAge ?? Infinity)))

      const held = () => dueAt !== undefined && dueAt > now()
      const due = (s: QueryState<T>) => !run && !held() && !fresh(s) && gateValues() !== undefined
      let marked: { from: QueryState<T>; to: QueryState<T> } | undefined

      const stopPoll = () => {
        cancelPoll?.()
        cancelPoll = undefined
      }
      const disarm = () => {
        clearTimeout(retryTimer)
        retryTimer = undefined
        stopPoll()
      }

      const arm = () => {
        if (dueAt === undefined || !subscribed || run) return
        retryTimer = setTimeout(load, Math.max(0, dueAt - now()))
      }

      const schedulePoll = (since: number) => {
        if (!spec.poll || !subscribed || done(state.get()) || run || !visible.get()) return
        stopPoll()
        cancelPoll = pace.after(spec.poll, load, since)
      }

      const taken = () => {
        const settling = [...waiters]
        waiters.clear()
        return (ok: boolean, result: unknown) => {
          for (const waiter of settling) waiter(ok, result)
        }
      }

      const drop = () => {
        run?.abort()
        run = undefined
        const s = state.get()
        if (s.refreshing) state.set({ ...s, refreshing: false })
      }

      const failOnNeed = () => {
        const failed = needs.map(([, need]) => need.get()).find((n) => n.status === "failed")
        if (!failed) return
        const { error } = failed as { error: unknown }
        const s = state.get()
        if (s.error === error && waiters.size === 0) return
        const settle = taken()
        state.set(
          s.status === "ready"
            ? { ...s, refreshing: false, error }
            : { status: "failed", error, refreshing: false },
        )
        settle(false, error)
        unwatch()
      }

      function load() {
        const values = gateValues()
        if (!values) return failOnNeed()
        run?.abort()
        disarm()
        const current = (run = new AbortController())
        runValues = values
        const since = pace.mark()
        const { gaveUp, ...before } = state.get()
        if (!before.refreshing || gaveUp) state.set({ ...before, refreshing: true })
        const given = Object.fromEntries(needs.map(([key], i) => [key, values[i]]))
        const load = spec.load as (...args: [...A, AbortSignal, Values<QueryNeeds>]) => Promise<T>
        new Promise<T>((resolve) => resolve(load(...args, current.signal, given))).then(
          (value) => {
            if (current.signal.aborted) return
            run = undefined
            refreshed = false
            failures = 0
            dueAt = undefined
            loadedAt = now()
            loadedSince = since
            const settle = taken()
            state.set({ status: "ready", value, refreshing: false })
            settle(true, value)
            unwatch()
            schedulePoll(since)
          },
          (error: unknown) => {
            if (current.signal.aborted) return
            run = undefined
            refreshed = false
            logger.warn(`[query] ${entryName} failed:`, error)
            const settle = taken()
            const gaveUp = !!backoff && ++failures >= (backoff.tries ?? Infinity)
            dueAt =
              backoff && !gaveUp
                ? now() + Math.min(backoff.baseMs * 2 ** (failures - 1), backoff.maxMs)
                : now()
            const held = state.get()
            const ended: { gaveUp?: true } = gaveUp ? { gaveUp } : {}
            state.set(
              held.status === "ready"
                ? { ...held, refreshing: false, error, ...ended }
                : { status: "failed", error, refreshing: false, ...ended },
            )
            settle(false, error)
            unwatch()
            if (backoff && !gaveUp) arm()
            else schedulePoll(since)
          },
        )
      }

      const resume = () => {
        if (!gateValues()) return failOnNeed()
        if (run) return
        if (waiters.size > 0 || (subscribed && due(state.get()))) return load()
        if (!subscribed) return
        if (held()) return arm()
        if (spec.poll && !done(state.get()) && visible.get())
          cancelPoll = pace.after(Math.max(0, spec.poll - (now() - loadedAt)), load, loadedSince)
      }

      const onGate = () => {
        const values = gateValues()
        if (!values) {
          disarm()
          drop()
          return failOnNeed()
        }
        if (run && values.some((value, i) => value !== runValues?.[i])) return load()
        resume()
      }

      const watch = () => {
        if (offGates || gates.length === 0) return
        const offs = gates.map((gate) => gate.subscribe(onGate))
        offGates = () => offs.forEach((off) => off())
      }
      const unwatch = () => {
        if (subscribed || waiters.size > 0) return
        offGates?.()
        offGates = undefined
      }

      const onSubscribed = () => {
        watch()
        if (spec.poll)
          offVisible = visible.subscribe(() => {
            if (!visible.get()) return stopPoll()
            if (!done(state.get()) && !run) load()
          })
        resume()
      }

      const onUnsubscribed = () => {
        subscribed = false
        offVisible?.()
        offVisible = undefined
        disarm()
        unwatch()
      }

      return {
        ...state.readonly,
        get() {
          const s = state.get()
          if (s.refreshing || subscribed || !due(s)) return s
          if (marked?.from !== s) marked = { from: s, to: { ...s, refreshing: true } }
          return marked.to
        },
        name: entryName,
        read(signal) {
          if (signal?.aborted)
            return Promise.reject(new WalletError("aborted", `${entryName} aborted`))
          const s = state.get()
          if (fresh(s) && s.status === "ready") return Promise.resolve(s.value)
          return new Promise<T>((resolve, reject) => {
            const aborted = () => {
              waiters.delete(waiter)
              unwatch()
              reject(new WalletError("aborted", `${entryName} aborted`))
            }
            const waiter = (ok: boolean, result: unknown) => {
              signal?.removeEventListener("abort", aborted)
              if (ok) resolve(result as T)
              else reject(result)
            }
            waiters.add(waiter)
            signal?.addEventListener("abort", aborted)
            watch()
            if (!run) load()
          })
        },
        refresh() {
          refreshed = true
          failures = 0
          load()
        },
      }
    }
  }
}
