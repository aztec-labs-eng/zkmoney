import { useState } from "react"
import type { Address } from "viem"
import {
  memoryStore,
  savedEtherfiAddress,
  type RecordSet,
  type Session,
  type StoredContact,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** A visitor's contact book, empty, built per mount. */
const noContacts = () =>
  memoryStore<RecordSet<StoredContact>>({ records: [], loaded: true, failed: false }).readonly

/** The most recently used saved ether.fi Cash address, `null` when none is kept; `undefined` while reading. */
export function useSavedEtherfiAddress({
  contacts,
}: Pick<Session, "contacts">): Address | null | undefined {
  const [none] = useState(noContacts)
  return useStore(contacts?.view ?? none, savedEtherfiAddress)
}
