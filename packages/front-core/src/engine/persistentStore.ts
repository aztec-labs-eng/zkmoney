import type { KvOp, KvStore } from "./kv"
import { memoryStore, type ReadonlyStore } from "./store"

/**
 * Typed records, one key per record (`<scope>/<name>/<id>`), loaded into memory at open. The
 * version lives at `<scope>/meta/<name>`. On a version change a `cache` store starts empty
 * and an `authoritative` one runs `migrate`; either way the result is saved in one transaction.
 */
export interface PersistentStoreSpec<T> {
  scope: string
  name: string
  version: number
  kind: "authoritative" | "cache"
  /** `from` is the saved version, undefined before the store first opened. */
  migrate?: (
    from: number | undefined,
    saved: ReadonlyMap<string, unknown>,
    kv: KvStore,
  ) => Migrated<T>
}

export interface Migrated<T> {
  records: Iterable<readonly [string, T]>
  /** Other writes that land in the same transaction. */
  ops?: readonly KvOp[]
}

export interface PersistentStore<T> {
  readonly records: ReadonlyStore<ReadonlyMap<string, T>>
  /** Settles once the open's migration or wipe is saved. */
  readonly ready: Promise<void>
  get(id: string): T | undefined
  /** Saves in the background. */
  put(id: string, record: T): void
  remove(id: string): void
  /** Resolves once every write is durable; a failed save puts the records back as they were. */
  commit(records: Iterable<readonly [string, T]>, removals?: Iterable<string>): Promise<void>
}

const BIGINT = "$bigint"

/** JSON with every bigint kept exactly, as `{ "$bigint": "<decimal>" }`. */
export function encodeRecord(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    typeof v === "bigint" ? { [BIGINT]: v.toString() } : v,
  )
}

export function decodeRecord(text: string): unknown {
  return JSON.parse(text, (_key, v: unknown) => {
    if (v === null || typeof v !== "object") return v
    const tagged = (v as Record<string, unknown>)[BIGINT]
    return typeof tagged === "string" && Object.keys(v).length === 1 ? BigInt(tagged) : v
  })
}

export function persistentStore<T>(kv: KvStore, spec: PersistentStoreSpec<T>): PersistentStore<T> {
  const prefix = `${spec.scope}/${spec.name}/`
  const metaKey = `${spec.scope}/meta/${spec.name}`
  const saved = new Map<string, unknown>()
  for (const key of kv.keys()) {
    if (!key.startsWith(prefix)) continue
    const raw = kv.getItem(key)
    if (raw !== null) saved.set(key.slice(prefix.length), decodeRecord(raw))
  }
  const stored = kv.getItem(metaKey)
  const from = stored === null ? undefined : Number(stored)

  let ready = Promise.resolve()
  let initial = saved as Map<string, T>
  if (from !== spec.version) {
    const migrated = upgrade(spec, from, saved, kv)
    initial = new Map(migrated.records)
    const ops: KvOp[] = [...(migrated.ops ?? [])]
    for (const id of saved.keys()) if (!initial.has(id)) ops.push([prefix + id, null])
    for (const [id, record] of initial) ops.push([prefix + id, encodeRecord(record)])
    ops.push([metaKey, String(spec.version)])
    ready = kv.commitTransaction(ops)
  }

  const store = memoryStore<ReadonlyMap<string, T>>(initial)
  const write = (changes: ReadonlyMap<string, T | undefined>) => {
    const next = new Map(store.get())
    for (const [id, record] of changes) {
      if (record === undefined) next.delete(id)
      else next.set(id, record)
    }
    store.set(next)
  }
  const changed = (records: Iterable<readonly [string, T]>, removals: Iterable<string>) => {
    const out = new Map<string, T | undefined>()
    for (const [id, record] of records) if (store.get().get(id) !== record) out.set(id, record)
    for (const id of removals) if (store.get().has(id)) out.set(id, undefined)
    return out
  }
  const opsOf = (changes: ReadonlyMap<string, T | undefined>): KvOp[] =>
    [...changes].map(([id, record]) => [
      prefix + id,
      record === undefined ? null : encodeRecord(record),
    ])

  return {
    records: store.readonly,
    ready,
    get: (id) => store.get().get(id),
    put(id, record) {
      if (store.get().get(id) === record) return
      write(new Map([[id, record]]))
      kv.setItem(prefix + id, encodeRecord(record))
    },
    remove(id) {
      if (!store.get().has(id)) return
      write(new Map([[id, undefined]]))
      kv.removeItem(prefix + id)
    },
    async commit(records, removals = []) {
      const changes = changed(records, removals)
      if (changes.size === 0) return
      const before = new Map([...changes.keys()].map((id) => [id, store.get().get(id)]))
      write(changes)
      try {
        await kv.commitTransaction(opsOf(changes))
      } catch (e) {
        const current = store.get()
        const undo = new Map([...before].filter(([id]) => current.get(id) === changes.get(id)))
        write(undo)
        throw e
      }
    },
  }
}

function upgrade<T>(
  spec: PersistentStoreSpec<T>,
  from: number | undefined,
  saved: ReadonlyMap<string, unknown>,
  kv: KvStore,
): Migrated<T> {
  if (spec.kind === "cache") return { records: [] }
  if (spec.migrate) return spec.migrate(from, saved, kv)
  if (from === undefined) return { records: [] }
  throw new Error(`${spec.name}: no migration from version ${from} to ${spec.version}`)
}
