import type { Address } from "viem"
import { migrateReceiveCodes } from "../../storageMigrations/receiveCodes"
import type { Database } from "../store/database"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

export interface ReceiveCode {
  requestId: string
  url: string
  amountAtomic: string
  tokenDecimals: number
  note?: string
  address?: Address
  day?: number
  expiresAt: number
  requester?: string
  listed?: string
}

export interface StoredReceiveCode {
  id: string
  code: ReceiveCode
}

export function isReceiveCode(v: unknown): v is ReceiveCode {
  const c = v as ReceiveCode
  return (
    typeof c?.requestId === "string" && typeof c.url === "string" && typeof c.expiresAt === "number"
  )
}

export interface ReceiveCodes {
  readonly view: ReadonlyStore<RecordSet<StoredReceiveCode>>
  get(id: string): Promise<ReceiveCode | null>
  put(id: string, code: ReceiveCode): Promise<void>
}

export function createReceiveCodes({
  db,
  legacy,
}: {
  db: Database
  legacy: Pick<Database, "range">
}): ReceiveCodes {
  const prefix = "acct/receiveCodes"
  const store = persistentStore<StoredReceiveCode>(db, {
    prefix,
    version: 2,
    id: (code) => code.id,
    migrate: (from, w) => migrateReceiveCodes(from, w, { db, prefix, legacy }),
    load: "all",
  })
  return {
    view: store.view,
    async get(id) {
      const saved = await store.get(id)
      return saved && isReceiveCode(saved.code) ? saved.code : null
    },
    put: (id, code) => store.put({ id, code }),
  }
}
