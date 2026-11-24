import { useMemo, useState } from "react"
import {
  memoryStore,
  nonContactInbox,
  selectContactDirectory,
  type Page,
  type PaymentRequest,
  type ReadonlyStore,
  type RecordSet,
  type Requests,
  type Session,
  type StoredContact,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** Pending requests from people outside the contact book. Empty while the Settings toggle is off. */
export function useNonContactRequests(
  session: Pick<Session, "contacts"> & {
    requests: Requests
    device: ReadonlyStore<{ allowNonContactRequests: boolean }>
    page: Pick<Page, "wallClock">
  },
): {
  requests: PaymentRequest[]
  /** The contacts could not be read, so no request is listed before a reload. */
  unavailable: boolean
  allowed: boolean
} {
  const { requests: store, device } = session
  const allowed = useStore(device, (s) => s.allowNonContactRequests)
  const [noContacts] = useState(
    () =>
      memoryStore<RecordSet<StoredContact>>({ records: [], loaded: true, failed: false }).readonly,
  )
  const { contacts, hydrated, failed } = useStore(
    session.contacts?.view ?? noContacts,
    selectContactDirectory,
  )
  const all = useStore(store.view)
  const loaded = useStore(store.loaded)
  const { wallClock } = session.page
  const now = useStore(wallClock)
  // Without a current read of the contacts a requester can be classified wrongly, and without the
  // payments a paid request reads as pending.
  const current = hydrated && !failed && loaded
  const requests = useMemo(
    () => (allowed && current ? nonContactInbox(all, contacts, now) : []),
    [allowed, current, all, contacts, now],
  )
  return {
    requests,
    unavailable: allowed && failed,
    allowed,
  }
}
