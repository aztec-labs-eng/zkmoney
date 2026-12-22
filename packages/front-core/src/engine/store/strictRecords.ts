import type { Database, Write } from "./database"
import {
  decodeRecord,
  encodeRecord,
  loadRecords,
  persistentStore,
  type RecordSet,
} from "./persistentStore"
import type { ReadonlyStore } from "./store"

export interface StrictRecords<R> {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<R>>
  get(key: string): Promise<R | null>
  apply(
    key: string,
    change: (current: R | undefined) => R | null | undefined,
  ): Promise<{ held: R | null; applied: boolean }>
}

export function strictRecords<R>(
  db: Database,
  spec: {
    prefix: string
    version: number
    after?: Promise<unknown>
    field: keyof R & string
    check(value: unknown, key: string): R
    checkSaved?(value: unknown, key: string): R
    migrate(
      from: number | undefined,
      w: Write,
      store: { prefix: string; id(record: R): string },
    ): Promise<void>
  },
): StrictRecords<R> {
  const keyOf = (value: unknown) => {
    const key = (value as Record<string, unknown> | null)?.[spec.field]
    return typeof key === "string" ? key.toLowerCase() : ""
  }
  const ids = { prefix: spec.prefix, id: keyOf }
  const store = persistentStore<R>(db, {
    ...ids,
    version: spec.version,
    after: spec.after,
    decode: (raw, id) => (spec.checkSaved ?? spec.check)(decodeRecord(raw), id),
    migrate: (from, w) => spec.migrate(from, w, ids),
    load: "all",
  })
  const readable = () => loadRecords(store.view)
  return {
    ready: store.ready,
    view: store.view,
    async get(key) {
      await readable()
      return (await store.get(key.toLowerCase())) ?? null
    },
    async apply(key, change) {
      await readable()
      const id = key.toLowerCase()
      return db.write(async (w) => {
        const current = await store.get(id, w)
        const next = change(current)
        if (next === undefined) return { held: current ?? null, applied: false }
        if (next === null) {
          if (current !== undefined) await store.remove(id, w)
          return { held: null, applied: true }
        }
        spec.check(decodeRecord(encodeRecord(next)), id)
        await store.apply(id, () => next, w)
        return { held: next, applied: true }
      })
    },
  }
}
