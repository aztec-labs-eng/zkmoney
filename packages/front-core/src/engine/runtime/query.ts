import type { Pace } from "@obsidion/core/cadence"
import { logger } from "../../utils/logger"
import { WalletError } from "../errors"
import type { Backoff, Input, Values } from "./service"
import { subscribedStore } from "../store/liveStore"
import { memoryStore, type ReadonlyStore } from "../store/store"

/**
 * A remote value per key, read once and cached. Subscribing to an entry starts its read when it is
 * pending or stale, and polls it while subscribed. `read()` returns a fresh value,
 * and every reader in the meantime shares one load. An entry shows as refreshing while it is read
 * again, or when the next subscribe would read it again. A failed re-read keeps the value and sets
 * `error`, which the next good read clears. An entry with `needs` or `when` loads only while every
 * need is ready and `when` holds: until then it is pending and not refreshing, and a `read()` waits.
 * A need whose build failed fails the entry with its error.
 */

/** What an entry holds, and whether a newer read is on its way. */
interface Held {
  /**
   * A newer read is on its way: a load is out, or the subscribe a view is about to make starts
   * one. It applies to whatever the entry holds, a failure included. Only views read it.
   */
  refreshing: boolean
  /** The last load failed. A good load clears it, and a ready entry keeps its value beside it. */
  error?: unknown
  /**
   * The backoff's tries ran out on this failure: no retry is owed. A refresh, a read or the next
   * subscribe reads it again.
   */
  gaveUp?: true
}

export type QueryState<T> =
  | (Held & { status: "pending" })
  | (Held & { status: "ready"; value: T })
  | (Held & { status: "failed"; error: unknown })

export interface QueryEntry<T> extends ReadonlyStore<QueryState<T>> {
  readonly name: string
  /** A fresh value: the cached one if not stale, else that of the load in flight or a new one. */
  read(signal?: AbortSignal): Promise<T>
  /** Reads again now, and a `read()` until it lands waits for it. A load in flight is dropped. */
  refresh(): void
}

/** How long a value is good: one number, or neither. */
type Freshness =
  /** The next `read()` or subscribe after `stale` ms loads it again. Never stale when omitted. */
  | { stale?: number; poll?: never }
  /**
   * Also loads it again every `poll` ms while subscribed and the page is visible. Stale after the
   * same time.
   */
  | { poll: number; stale?: never }

type SpecBase<T> = Freshness & {
  /** Loads only while true; false aborts the load in flight. */
  when?: ReadonlyStore<boolean>
  /** A value that can no longer change: it never goes stale, and its polls stop. */
  final?: (value: T) => boolean
  /**
   * Retries a failed load while the entry is subscribed, until `tries` loads in a row have failed.
   * A refresh starts the tries over. Without one, the next read or subscribe loads it again.
   */
  retry?: Backoff & { tries?: number }
}

export type QuerySpec<A extends unknown[], T> = SpecBase<T> & {
  needs?: never
  /** The entry's key arguments, then the signal a `refresh()` aborts. */
  load: (...args: [...A, AbortSignal]) => Promise<T>
}

/** A spec whose load needs services. Its query names their types: `query<A, T, N>`. */
/** The services a load needs: each a service, or any store of a service's state. */
export type QueryNeeds = Record<string, Input<unknown>>

export type NeedingQuerySpec<A extends unknown[], T, N extends QueryNeeds> = SpecBase<T> & {
  /**
   * The services the load needs. An entry loads only while all of them are ready, and a need that
   * leaves ready or is replaced aborts the load in flight. A need that fails fails the entry.
   */
  needs: N
  /** The entry's key arguments, the signal a `refresh()` aborts, then the value of each need. */
  load: (...args: [...A, AbortSignal, Values<N>]) => Promise<T>
}

export interface QueryDeps {
  /** The page's: every poll waits on it, so a test world wakes it. */
  pace: Pick<Pace, "after" | "mark">
  /** Polls pause while false. */
  visible: ReadonlyStore<boolean>
  /** The page's wall time, ms epoch: staleness and backoffs count from it. */
  now: () => number
}

export type Query<A extends unknown[], T> = (...args: A) => QueryEntry<T>

/** The state of a read no view starts: for a view with nothing to read yet. */
export const UNREAD: ReadonlyStore<QueryState<never>> = memoryStore<QueryState<never>>({
  status: "pending",
  refreshing: false,
}).readonly

const HEX = /^0x[0-9a-f]*$/i

/**
 * The entry key of `args`, equal for equal values: a bigint by its value, a hex string (an
 * address) in lowercase, an object with a `toString` of its own (an AztecAddress, an Fr) by that
 * string, and a plain object or an array by its fields.
 */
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

/** The page's query constructor, over its pace, visibility and clock. */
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
    /** Each need's value, or undefined while a need is not ready or `when` is false. */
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
      // The read a subscribe starts reaches the first subscriber, which is listening by then.
      const state = subscribedStore<QueryState<T>>({ status: "pending", refreshing: false }, () => {
        subscribed = true
        onSubscribed()
        return onUnsubscribed
      })
      /** Readers waiting on the load in flight, or on the one a refresh puts in its place. */
      const waiters = new Set<(ok: boolean, result: unknown) => void>()
      let run: AbortController | undefined
      let loadedAt = 0
      /** The pace mark the last load to land began at. A wake after it is one no load has read. */
      let loadedSince: number | undefined
      /** A refresh asked for a new value: the cached one is not fresh until a load lands. */
      let refreshed = false
      let subscribed = false
      let failures = 0
      /**
       * When the retry a failed load is owed falls due: after its backoff, or at once without one.
       * Only a backoff arms a timer, and only while subscribed.
       */
      let dueAt: number | undefined
      let retryTimer: ReturnType<typeof setTimeout> | undefined
      let cancelPoll: (() => void) | undefined
      let offVisible: (() => void) | undefined
      let offGates: (() => void) | undefined
      /** The need values of the load in flight. */
      let runValues: unknown[] | undefined

      /** `s` holds a value `final` accepts: it never goes stale, and its polls stop. */
      const done = (s: QueryState<T>) => s.status === "ready" && spec.final?.(s.value) === true
      const fresh = (s: QueryState<T>) =>
        s.status === "ready" &&
        !refreshed &&
        (done(s) || (dueAt === undefined && now() - loadedAt < (maxAge ?? Infinity)))

      /** A backoff holds the retry a failed load is owed. */
      const held = () => dueAt !== undefined && dueAt > now()
      /** A subscribe now would load `s` again. */
      const due = (s: QueryState<T>) => !run && !held() && !fresh(s) && gateValues() !== undefined
      /** `s` marked refreshing, kept so equal reads get the same object. */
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

      /** The backoff retry due at `dueAt`, while subscribed. */
      const arm = () => {
        if (dueAt === undefined || !subscribed || run) return
        retryTimer = setTimeout(load, Math.max(0, dueAt - now()))
      }

      /** The next poll, `since` the pace mark the last load began at. */
      const schedulePoll = (since: number) => {
        if (!spec.poll || !subscribed || done(state.get()) || run || !visible.get()) return
        stopPoll()
        cancelPoll = pace.after(spec.poll, load, since)
      }

      /** This load's readers, taken before its result notifies, so a reader added then waits for its own. */
      const taken = () => {
        const settling = [...waiters]
        waiters.clear()
        return (ok: boolean, result: unknown) => {
          for (const waiter of settling) waiter(ok, result)
        }
      }

      /** Aborts the load in flight, which the next load replaces; its readers wait for that one. */
      const drop = () => {
        run?.abort()
        run = undefined
        const s = state.get()
        if (s.refreshing) state.set({ ...s, refreshing: false })
      }

      /** A need whose build failed fails the entry, as a failed load does, and its readers with it. */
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

      /** Starts the work a reader or a subscriber is owed, once the gates are open. */
      const resume = () => {
        if (!gateValues()) return failOnNeed()
        if (run) return
        if (waiters.size > 0 || (subscribed && due(state.get()))) return load()
        if (!subscribed) return
        // A retry owed outlives the subscription, whether the entry failed or kept its value.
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

      /** Watches the gates while someone subscribes or waits on a read. */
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
        /** An entry a subscribe reads again shows as refreshing from the first `get()`. */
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
