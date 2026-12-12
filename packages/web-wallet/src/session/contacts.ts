import {
  memoryStore,
  selectContactDirectory,
  type ContactDirectory,
  type ReadonlyStore,
  type RecordSet,
  type StoredContact,
  type Session,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { payeeName } from "@obsidion/wallet-features/contacts/contactsView"
import { useSession } from "./session"

const NO_CONTACTS = memoryStore<RecordSet<StoredContact>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

/** The account's contact book; a visitor's is empty. */
export const contactBook = (
  open: Pick<Session, "contacts">,
): ReadonlyStore<RecordSet<StoredContact>> => open.contacts?.view ?? NO_CONTACTS

/** The payment directory over the account's contact book. */
export const useContactDirectory = (): ContactDirectory =>
  useStore(contactBook(useSession()), selectContactDirectory)

/** A payee's tag as the wallet shows it: the name the account saved for it, else the @tag. */
export function usePayeeName(tag: string): string
export function usePayeeName(tag: string | undefined): string | undefined
export function usePayeeName(tag: string | undefined): string | undefined {
  const { records } = useStore(contactBook(useSession()))
  return tag === undefined ? undefined : payeeName(records, tag)
}
