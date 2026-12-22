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
import { payeeName } from "@obsidion/wallet-features/contactName"
import { useSession } from "./session"

const NO_CONTACTS = memoryStore<RecordSet<StoredContact>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

export const contactBook = (
  open: Pick<Session, "contacts">,
): ReadonlyStore<RecordSet<StoredContact>> => open.contacts?.view ?? NO_CONTACTS

export const useContactDirectory = (): ContactDirectory =>
  useStore(contactBook(useSession()), selectContactDirectory)

export function usePayeeName(tag: string): string
export function usePayeeName(tag: string | undefined): string | undefined
export function usePayeeName(tag: string | undefined): string | undefined {
  const { records } = useStore(contactBook(useSession()))
  return tag === undefined ? undefined : payeeName(records, tag)
}
