/**
 * Storage migration: the contact book older builds saved as one blob. Remove when no supported
 * build older than the one that writes `acct/contacts` v1 remains and the rollup migration
 * (ZKM-1625) reads no legacy book.
 */
import {
  isValidContact,
  reconcileL1Duplicates,
  type StoredContact,
} from "../engine/contacts/contacts"
import type { Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import { encodeRecord, timeKey } from "../engine/store/persistentStore"

export const CONTACT_STORAGE_KEY = "obsidion_contacts"

export function legacyBook(raw: string): unknown[] | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  return Array.isArray(parsed) ? parsed : undefined
}

export async function migrateContacts(
  from: number | undefined,
  w: Write,
  prefix: string,
): Promise<void> {
  if (from !== undefined) throw new WalletError("invariant", `contacts: unknown version ${from}`)
  const raw = await w.get(CONTACT_STORAGE_KEY)
  if (raw === undefined) return
  const book = legacyBook(raw)
  if (!book) throw new WalletError("unknown", "contacts: the saved book does not read as a list")
  const carried = book.flatMap((entry, index): StoredContact[] =>
    isValidContact(entry) ? [{ ...entry, id: timeKey(index) }] : [],
  )
  for (const contact of reconcileL1Duplicates(carried))
    w.put(`${prefix}/${contact.id}`, encodeRecord(contact))
}
