import { useState } from "react"
import type { Address } from "viem"
import {
  etherfiAvailable,
  memoryStore,
  savedEtherfiAddress,
  swapManifestRead,
  type Page,
  type RecordSet,
  type Session,
  type StoredContact,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useOxideTuple } from "./useOxideTuple"

/** `etherfiAvailable` on this page's manifest; `false` while not `enabled`, which reads nothing. */
export function useEtherfiAvailable(
  session: Pick<Session, "page"> & { page: Pick<Page, "config" | "chain"> },
  enabled = true,
): boolean | undefined {
  const { config } = session.page
  const tuple = useOxideTuple(session, enabled && swapManifestRead(config))
  return enabled ? etherfiAvailable(config, tuple) : false
}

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
