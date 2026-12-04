import {
  approvedContactTags,
  isFromNonContact,
  nonContactInbox,
  type ContactRow,
  type PaymentRequest,
} from "@obsidion/front-core/headless"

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
