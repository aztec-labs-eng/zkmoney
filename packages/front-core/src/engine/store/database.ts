import { WalletError } from "../errors"
import { batch } from "./store"

export type Op = readonly [key: string, value: string | null]

export interface RangeOptions {
  after?: string
  before?: string
  limit?: number
  reverse?: boolean
}

export interface DatabaseBackend {
  get(key: string): Promise<string | undefined>
  getMany(keys: readonly string[]): Promise<(string | undefined)[]>
  range(prefix: string, opts?: RangeOptions): Promise<[string, string][]>
  apply(ops: readonly Op[]): Promise<void>
  durable?(): boolean
}

export interface Reads {
  readonly prefix: string
  get(key: string): Promise<string | undefined>
  getMany(keys: readonly string[]): Promise<(string | undefined)[]>
}

export interface Write extends Reads {
  put(key: string, value: string): void
  remove(key: string): void
  scoped(prefix: string): Write
}

export interface Database extends Reads {
  range(prefix: string, opts?: RangeOptions): Promise<[string, string][]>
  write<T>(fn: (w: Write) => Promise<T>): Promise<T>
  scoped(prefix: string, signal?: AbortSignal): Database
  onCommit(listener: (ops: readonly Op[]) => void): () => void
  durable(): boolean
}

function hear(listener: (ops: readonly Op[]) => void, ops: readonly Op[]): void {
  try {
    listener(ops)
  } catch (e) {
    queueMicrotask(() => {
      throw e
    })
  }
}

export function openDatabase(backend: DatabaseBackend): Database {
  const listeners = new Set<(ops: readonly Op[]) => void>()
  let queue: Promise<unknown> = Promise.resolve()

  const commit = async (ops: readonly Op[]) => {
    await backend.apply(ops)
    batch(() => {
      for (const listener of [...listeners]) hear(listener, ops)
    })
  }

  const write = <T>(fn: (w: Write) => Promise<T>): Promise<T> => {
    const run = async () => {
      const staged = new Map<string, string | null>()
      let open = true
      const assertOpen = () => {
        if (!open) throw new WalletError("invariant", "write used after it ended")
      }
      const stagedView = (prefix: string): Write => ({
        prefix,
        async get(key) {
          assertOpen()
          const at = prefix + key
          if (staged.has(at)) return staged.get(at) ?? undefined
          return backend.get(at)
        },
        async getMany(keys) {
          assertOpen()
          const at = keys.map((key) => prefix + key)
          const fetched = at.filter((key) => !staged.has(key))
          const saved = await backend.getMany(fetched)
          const read = new Map(fetched.map((key, i) => [key, saved[i]]))
          return at.map((key) => (staged.has(key) ? staged.get(key) ?? undefined : read.get(key)))
        },
        put(key, value) {
          assertOpen()
          staged.set(prefix + key, value)
        },
        remove(key) {
          assertOpen()
          staged.set(prefix + key, null)
        },
        scoped: (inner) => stagedView(prefix + inner),
      })
      try {
        const result = await fn(stagedView(""))
        if (staged.size > 0) await commit([...staged])
        return result
      } finally {
        open = false
      }
    }
    const done = queue.then(run, run)
    queue = Promise.allSettled([done])
    return done
  }

  const view = (prefix: string, signal?: AbortSignal): Database => {
    const mine = new Set<() => void>()
    signal?.addEventListener("abort", () => {
      for (const off of [...mine]) off()
    })
    return {
      prefix,
      get: (key) => backend.get(prefix + key),
      getMany: (keys) => backend.getMany(keys.map((key) => prefix + key)),
      async range(inner, opts = {}) {
        const at = (key: string | undefined) => (key === undefined ? undefined : prefix + key)
        const entries = await backend.range(prefix + inner, {
          ...opts,
          after: at(opts.after),
          before: at(opts.before),
        })
        return entries.map(([key, value]) => [key.slice(prefix.length), value])
      },
      write: (fn) => write((w) => fn(prefix ? w.scoped(prefix) : w)),
      durable: () => backend.durable?.() ?? true,
      scoped: (inner, own) =>
        view(prefix + inner, own && signal ? AbortSignal.any([signal, own]) : own ?? signal),
      onCommit(listener) {
        if (signal?.aborted) return () => {}
        const heard = (ops: readonly Op[]) => {
          const under = ops.flatMap(([key, value]): Op[] =>
            key.startsWith(prefix) ? [[key.slice(prefix.length), value]] : [],
          )
          if (under.length > 0) listener(under)
        }
        listeners.add(heard)
        const off = () => {
          listeners.delete(heard)
          mine.delete(off)
        }
        mine.add(off)
        return off
      },
    }
  }

  return view("")
}
