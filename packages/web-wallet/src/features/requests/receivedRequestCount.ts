import { useMemo } from "react"
import {
  approvedContactTags,
  isFromNonContact,
  nonContactInbox,
  type ContactRow,
  type PaymentRequest,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useContactDirectory } from "../../session/contacts"
import { useSession } from "../../session/session"

/**
 * The received requests still waiting on the user, the set Requests counts on its Received tab:
 * open ones from contacts as the feed lists them, and those from everyone else while Settings
 * allows them. None until the contact book is read, since a requester could be classed wrongly.
 */
export function selectReceivedRequestCount(
  requests: readonly PaymentRequest[],
  {
    contacts,
    contactsCurrent,
    nonContactsListed,
    now,
  }: {
    contacts: readonly ContactRow[]
    contactsCurrent: boolean
    /** Requests from non-contacts are allowed and the requests store is loaded. */
    nonContactsListed: boolean
    now: number
  },
): number {
  if (!contactsCurrent) return 0
  const tags = approvedContactTags(contacts)
  const fromContacts = requests.filter(
    (r) =>
      r.direction === "incoming" &&
      r.status === "pending" &&
      !(r.expiresAt != null && now > r.expiresAt) &&
      !r.unlisted &&
      !isFromNonContact(r, tags),
  ).length
  return fromContacts + (nonContactsListed ? nonContactInbox(requests, contacts, now).length : 0)
}

/** The count on the navigation's Requests entry. */
export function useReceivedRequestCount(): number {
  const { requests: store, device, page } = useSession()
  const allowed = useStore(device, (s) => s.allowNonContactRequests)
  const { contacts, hydrated, failed } = useContactDirectory()
  const requests = useStore(store.view)
  const loaded = useStore(store.loaded)
  const now = useStore(page.wallClock)
  return useMemo(
    () =>
      selectReceivedRequestCount(requests, {
        contacts,
        contactsCurrent: hydrated && !failed,
        nonContactsListed: allowed && loaded,
        now,
      }),
    [requests, contacts, hydrated, failed, allowed, loaded, now],
  )
}
