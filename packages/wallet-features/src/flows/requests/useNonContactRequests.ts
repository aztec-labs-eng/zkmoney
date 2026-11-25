import { useMemo } from "react"
import {
  nonContactInbox,
  type ContactDirectory,
  type Page,
  type PaymentRequest,
  type ReadonlyStore,
  type Requests,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** Pending requests from people outside the contact book. Empty while the Settings toggle is off. */
export function useNonContactRequests(
  session: {
    requests: Requests
    device: ReadonlyStore<{ allowNonContactRequests: boolean }>
    page: Pick<Page, "wallClock">
  },
  { contacts, hydrated, failed }: ContactDirectory,
): {
  requests: PaymentRequest[]
  /** The contacts could not be read, so no request is listed before a reload. */
  unavailable: boolean
  allowed: boolean
} {
  const { requests: store, device } = session
  const allowed = useStore(device, (s) => s.allowNonContactRequests)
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
