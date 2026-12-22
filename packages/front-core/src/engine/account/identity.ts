import type { Database, Reads, Write } from "../store/database"
import type { Sourced } from "../store/legacyStore"
import { decodeRecord, encodeRecord, loadRecords, persistentStore } from "../store/persistentStore"
import { derived, type ReadonlyStore } from "../store/store"
import { LEGACY_IDENTITY_KEY, migrateIdentity } from "../../storageMigrations/identity"

export { LEGACY_IDENTITY_KEY }

export interface WalletIdentity {
  handle?: string
  address: string
  claimedAt: number
  pending?: boolean
}

export type IdentityView = Sourced<WalletIdentity | null> & { failed: boolean }

export interface Identity extends ReadonlyStore<IdentityView> {
  readonly ready: Promise<void>
}

const RECORD = "acct/identity/current"

export function stageIdentity(w: Write, prefix: string, identity: WalletIdentity | null): void {
  if (!identity) {
    w.remove(prefix + RECORD)
    return w.remove(LEGACY_IDENTITY_KEY)
  }
  w.put(prefix + RECORD, encodeRecord(identity))
  w.put(LEGACY_IDENTITY_KEY, JSON.stringify(identity))
}

export async function readIdentity(reads: Pick<Reads, "get">): Promise<WalletIdentity | null> {
  const raw = await reads.get(RECORD)
  return raw === undefined ? null : (decodeRecord(raw) as WalletIdentity)
}

export interface IdentityDeps {
  db: Database
  legacy: Pick<Reads, "get">
  opened(): string | undefined
}

export function createIdentity({ db, legacy, opened }: IdentityDeps): Identity {
  const store = persistentStore<WalletIdentity>(db, {
    prefix: "acct/identity",
    version: 1,
    id: () => "current",
    load: "all",
    migrate: (from, w) => migrateIdentity(from, w, { legacy, opened, record: RECORD }),
  })
  const view = derived([store.view], ({ records, loaded, failed }) => ({
    value: records[0] ?? null,
    loaded,
    failed,
  }))
  return {
    ...view,
    get ready() {
      return store.ready.then(async () => void (await loadRecords(store.view)))
    },
  }
}
