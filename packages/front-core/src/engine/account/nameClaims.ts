import type { Database, Write } from "../store/database"
import { persistentStore } from "../store/persistentStore"
import { migrateNameClaims } from "../../storageMigrations/nameClaims"

export interface NameClaimRecord {
  address: string
  handle: string
  nameHash?: string
  signature: string
  nonce: string
  deadline: string
  terms?: {
    fee: string
    minDeposit: string
    nonce: string
    deadline: string
    signature: string
  }
}

export interface NameClaims {
  readonly ready: Promise<void>
  get(address: string): Promise<NameClaimRecord | undefined>
  put(record: NameClaimRecord, w?: Write): Promise<void>
}

const claimId = (address: string) => address.toLowerCase()

export function createNameClaims({ db }: { db: Database }): NameClaims {
  const store = persistentStore<NameClaimRecord>(db, {
    prefix: "acct/nameClaims",
    version: 1,
    id: (record) => claimId(record.address),
    load: "all",
    migrate: (from, w) => migrateNameClaims(from, w, { id: claimId }),
  })
  return {
    ready: store.ready,
    get: (address) => store.get(claimId(address)),
    put: (record, w) => store.put(record, w),
  }
}
