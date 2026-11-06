import { logger } from "../utils/logger"
import { WalletError } from "./errors"
import { memoryStore, type ReadonlyStore } from "./store"

/**
 * An async value with a lifetime: pending, ready or failed. It is built from its input resources
 * once they are all ready, and rebuilt when one of their values changes or `changes` fires. Its
 * spec says how a failure is retried and how long a value is kept. A rebuild aborts the build in
 * flight and releases the value it replaces.
 */

export interface Backoff {
  baseMs: number
  maxMs: number
}

export type ResourceState<T> =
  | { status: "pending" }
  | { status: "ready"; value: T }
  /** `retrying`: a backoff retry is building; readers waiting for a value keep waiting. */
  | { status: "failed"; error: unknown; retryAt?: number; retrying?: true }

export interface Resource<T> extends ReadonlyStore<ResourceState<T>> {
  readonly name: string
  /** Starts a lazy resource and its inputs. A task's `needs` never demands. */
  demand(): void
  /** Builds again now, ahead of any backoff; the only retry of a "manual" resource. */
  retry(): void
  /** Aborts the build in flight and releases the value. */
  close(): void
}

export interface BuildCtx {
  /** Aborted when an input changes, `changes` fires, or the resource closes. */
  signal: AbortSignal
  /** `use(value)` now and on each change of `source`; `use(undefined)` once this value is replaced. */
  follow<V>(source: Resource<V>, use: (value: V | undefined) => void): void
}

export type ResourceSpec<From extends readonly Resource<unknown>[]> = {
  from: From
  /** Builds nothing until `demand()`. */
  lazy?: boolean
  /** How long a ready value is kept, in ms: a demand after that builds it again. Forever by default. */
  keep?: number
  /** Another reason to rebuild, such as a manifest roll; heard once demanded. Returns the unsubscribe. */
  changes?(onChange: () => void): () => void
} & (
  | {
      retry?: "backoff"
      /** A failed build retries after `baseMs`, doubling to `maxMs`; "manual" waits for `retry()`. */
      backoff: Backoff | "manual"
    }
  | {
      /** A failed build is built again on its next demand; nothing retries on its own. */
      retry: "onDemand"
      backoff?: never
    }
)

export type Values<From> = { [K in keyof From]: From[K] extends Resource<infer V> ? V : never }

export function valueOf<T>(r: ReadonlyStore<ResourceState<T>>): T | undefined {
  const state = r.get()
  return state.status === "ready" ? state.value : undefined
}

/**
 * `r`'s value once ready; demands it. Rejects with the build's error when it fails, and stops
 * waiting once `signal` aborts.
 */
export function readyValue<T>(r: Resource<T>, signal?: AbortSignal): Promise<T> {
  r.demand()
  return new Promise((resolve, reject) => {
    let done = false
    const end = (settle: () => void) => {
      done = true
      off()
      signal?.removeEventListener("abort", aborted)
      settle()
    }
    const aborted = () => end(() => reject(new WalletError("aborted", `${r.name} aborted`)))
    const check = () => {
      if (done) return
      const state = r.get()
      if (state.status === "ready") end(() => resolve(state.value))
      else if (state.status === "failed" && !state.retrying) end(() => reject(state.error))
    }
    const off = r.subscribe(check)
    if (signal?.aborted) return aborted()
    signal?.addEventListener("abort", aborted)
    check()
  })
}

/** A lazy resource with no inputs, built on its first demand and on a later one once it failed. */
export const ON_DEMAND = { from: [], lazy: true, retry: "onDemand" } as const

/** `r` as a store whose subscribers demand it: a view that reads it starts it. */
export function demanding<T>(r: Resource<T>): ReadonlyStore<ResourceState<T>> {
  return {
    get: () => r.get(),
    subscribe(listener) {
      const off = r.subscribe(listener)
      r.demand()
      return off
    },
  }
}

/** A resource ready from the start: a page's fixed input. */
export function fixed<T>(name: string, value: T): Resource<T> {
  const state = memoryStore<ResourceState<T>>({ status: "ready", value })
  return { ...state.readonly, name, demand() {}, retry() {}, close() {} }
}

/** A build that resolves undefined stays pending until an input changes or `changes` fires. */
export function resource<const From extends readonly Resource<unknown>[], T>(
  name: string,
  spec: ResourceSpec<From>,
  build: (inputs: Values<From>, ctx: BuildCtx) => Promise<T | undefined>,
): Resource<T> {
  const state = memoryStore<ResourceState<T>>({ status: "pending" })
  const backoff = spec.retry === "onDemand" ? "manual" : spec.backoff
  const keep = spec.keep ?? Infinity
  let builtAt = 0
  let demanded = !spec.lazy
  let closed = false
  let built: unknown[] | undefined
  let run: AbortController | undefined
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const inputs = (): unknown[] | undefined => {
    const values = spec.from.map((r) => r.get())
    return values.every((s) => s.status === "ready")
      ? values.map((s) => (s as { value: unknown }).value)
      : undefined
  }

  const release = (retrying = false) => {
    clearTimeout(timer)
    run?.abort()
    run = undefined
    built = undefined
    const current = state.get()
    if (retrying && current.status === "failed") state.set({ ...current, retrying: true })
    else if (current.status !== "pending") state.set({ status: "pending" })
  }

  const start = (values: unknown[], retrying = false) => {
    release(retrying)
    const current = (run = new AbortController())
    built = values
    builtAt = Date.now()
    const { signal } = current
    const follow = <V>(source: Resource<V>, use: (value: V | undefined) => void) => {
      let last = valueOf(source)
      use(last)
      const off = source.subscribe(() => {
        const next = valueOf(source)
        if (next !== last) use((last = next))
      })
      signal.addEventListener("abort", () => (off(), use(undefined)))
    }
    build(values as Values<From>, { signal, follow }).then(
      (value) => {
        if (signal.aborted || value === undefined) return
        failures = 0
        state.set({ status: "ready", value })
      },
      (error: unknown) => {
        if (signal.aborted) return
        logger.warn(`[resource] ${name} failed:`, error)
        if (backoff === "manual") return state.set({ status: "failed", error })
        failures++
        const delay = Math.min(backoff.baseMs * 2 ** (failures - 1), backoff.maxMs)
        state.set({ status: "failed", error, retryAt: Date.now() + delay })
        timer = setTimeout(() => !signal.aborted && start(values, true), delay)
      },
    )
  }

  /** Builds when demanded and every input is ready, unless the value in place was built from the same inputs. */
  const follows = (force = false) => {
    if (closed || !demanded) return
    const values = inputs()
    if (!values) return release()
    const same = built?.length === values.length && values.every((v, i) => Object.is(v, built?.[i]))
    if (force || !same) start(values)
  }

  const offs = spec.from.map((r) => r.subscribe(() => follows()))
  let offChanges: (() => void) | undefined
  const hearChanges = () => (offChanges ??= spec.changes?.(() => follows(true)))
  if (demanded) hearChanges()
  follows()

  return {
    ...state.readonly,
    name,
    demand() {
      for (const r of spec.from) r.demand()
      if (!demanded) {
        demanded = true
        hearChanges()
        return follows()
      }
      const now = state.get()
      const failed = now.status === "failed" && spec.retry === "onDemand"
      if (failed || (now.status === "ready" && Date.now() - builtAt >= keep)) follows(true)
    },
    retry: () => follows(true),
    close() {
      if (closed) return
      closed = true
      for (const off of offs) off()
      offChanges?.()
      release()
    },
  }
}

/**
 * One lazy resource per key, read again on its next demand once it failed or is older than `keep`;
 * with a `backoff`, a failure retries on it instead. The key is by default the first argument, an
 * address, in lowercase.
 */
export function keyedResource<A extends [string, ...unknown[]], T>(
  name: string,
  get: (...args: A) => Promise<T>,
  {
    key = (...args) => args[0].toLowerCase(),
    keep,
    backoff,
  }: { key?: (...args: A) => string; keep?: number; backoff?: Backoff } = {},
): (...args: A) => Resource<T> {
  const spec = backoff ? { from: [] as const, lazy: true, keep, backoff } : { ...ON_DEMAND, keep }
  const resources = new Map<string, Resource<T>>()
  return (...args) => {
    const k = key(...args)
    let r = resources.get(k)
    if (!r) resources.set(k, (r = resource(`${name}:${k}`, spec, () => get(...args))))
    return r
  }
}
