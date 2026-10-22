import type { KvOp, KvStore } from "./kv"
import { batch, memoryStore, type ReadonlyStore } from "./store"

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
  /** Saves in the background, or with the open `stage`. */
  put(id: string, record: T): void
  remove(id: string): void
  /** Resolves once every write is durable; a failed save puts the records back as they were. */
  commit(records: Iterable<readonly [string, T]>, removals?: Iterable<string>): Promise<void>
  /** Runs `write` at once; its `put`s and `remove`s apply in memory and save with `commitAll`. */
  stage(write: () => void): Staged
}

/**
 * Writes applied in memory and not yet saved. `commitAll` saves them with the others in one
 * transaction, so progress such as a scan cursor never lands without the records it covers.
 */
export interface Staged {
  readonly kv: KvStore
  readonly ops: readonly KvOp[]
  /** Puts memory back as it was, keeping any write made since. */
  undo(): void
  /** Runs once the transaction is durable. */
  done?(): void
}

/** Saves every staged write in one transaction; a failed save undoes each in memory and throws. */
export async function commitAll(parts: readonly Staged[]): Promise<void> {
  const kv = parts[0]?.kv
  if (parts.some((part) => part.kv !== kv)) throw new Error("commitAll: writes span databases")
  const ops = parts.flatMap((part) => part.ops)
  try {
    if (kv && ops.length > 0) await kv.commitTransaction(ops)
  } catch (e) {
    for (const part of [...parts].reverse()) part.undo()
    throw e
  }
  for (const part of parts) part.done?.()
}

/** Plain keys that save with staged records. */
export function keyWrites(kv: KvStore, ops: readonly KvOp[]): Staged {
  return { kv, ops, undo: () => {} }
}

/** Saves a scan's staged rows and its progress keys, such as its cursor, in one transaction. */
export function commitWithCursor(rows: Staged, progress: readonly KvOp[]): Promise<void> {
  return commitAll([rows, keyWrites(rows.kv, progress)])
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
  /** Each id the open stage wrote, with its value before. */
  let staging: Map<string, T | undefined> | undefined
  const set = (id: string, record: T | undefined) => {
    const current = store.get()
    if (current.get(id) === record && (record !== undefined || !current.has(id))) return false
    if (staging && !staging.has(id)) staging.set(id, current.get(id))
    const next = new Map(current)
    if (record === undefined) next.delete(id)
    else next.set(id, record)
    store.set(next)
    return true
  }
  /** Restores `before` wherever the record is still the one `after` holds. */
  const restore = (
    before: ReadonlyMap<string, T | undefined>,
    after: ReadonlyMap<string, T | undefined>,
  ) =>
    batch(() => {
      for (const [id, record] of before) if (store.get().get(id) === after.get(id)) set(id, record)
    })
  const snapshot = (ids: Iterable<string>) =>
    new Map([...ids].map((id) => [id, store.get().get(id)]))

  const stage = (write: () => void): Staged => {
    if (staging) throw new Error(`${spec.name}: stages do not nest`)
    const before = new Map<string, T | undefined>()
    staging = before
    try {
      batch(write)
    } catch (e) {
      restore(before, snapshot(before.keys()))
      throw e
    } finally {
      staging = undefined
    }
    const after = snapshot(before.keys())
    const ops: KvOp[] = [...after].map(([id, record]) => [
      prefix + id,
      record === undefined ? null : encodeRecord(record),
    ])
    return { kv, ops, undo: () => restore(before, after) }
  }

  return {
    records: store.readonly,
    ready,
    get: (id) => store.get().get(id),
    put(id, record) {
      if (set(id, record) && !staging) kv.setItem(prefix + id, encodeRecord(record))
    },
    remove(id) {
      if (set(id, undefined) && !staging) kv.removeItem(prefix + id)
    },
    commit(records, removals = []) {
      return commitAll([
        stage(() => {
          for (const [id, record] of records) set(id, record)
          for (const id of removals) set(id, undefined)
        }),
      ])
    },
    stage,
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
