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

const noContacts = () =>
  memoryStore<RecordSet<StoredContact>>({ records: [], loaded: true, failed: false }).readonly

export function useSavedEtherfiAddress({
  contacts,
}: Pick<Session, "contacts">): Address | null | undefined {
  const [none] = useState(noContacts)
  return useStore(contacts?.view ?? none, savedEtherfiAddress)
}
