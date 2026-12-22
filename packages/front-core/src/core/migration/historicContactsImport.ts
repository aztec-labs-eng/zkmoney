import type { IStorageAdapter } from "../storages/adapter"
import { storedContacts, type Contact, type Contacts } from "../../engine/contacts/contacts"
import type { RetiredDatabase } from "./historicActivityImport"
import { WalletError } from "../../engine/errors"

export const HISTORIC_CONTACTS_IMPORTED_KEY = "@obsidion/historic-contacts/imported/v1"

export interface HistoricContactsImportDeps {
  now: () => number
  // eslint-disable-next-line local/legacy-store -- ZKM-1625
  storage: IStorageAdapter
  readOtherDatabases<T>(read: (db: RetiredDatabase) => T): Promise<T[]>
  contacts: Pick<Contacts, "importContacts">
  ownsStorage?: () => boolean
  holdSession?: <T>(fn: () => Promise<T>) => Promise<T>
}

export async function importHistoricContacts(
  deps: HistoricContactsImportDeps,
): Promise<number | null> {
  if ((await deps.storage.getItem(HISTORIC_CONTACTS_IMPORTED_KEY)) !== null) return null
  const books = await deps.readOtherDatabases((db) => storedContacts(db))
  const writes = async () => {
    if (deps.ownsStorage && !deps.ownsStorage()) {
      throw new WalletError("account.changed", "the account changed during the import")
    }
    const added = await deps.contacts.importContacts(books.flat().filter(carriesOver))
    await deps.storage.setItem(HISTORIC_CONTACTS_IMPORTED_KEY, String(deps.now()))
    return added
  }
  return deps.holdSession ? deps.holdSession(writes) : writes()
}

function carriesOver(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Partial<Contact>
  if (entry.addressKind === "ethereum-l1") return true
  return (entry.addressKind ?? "aztec-l2") === "aztec-l2" && !!entry.tag
}
