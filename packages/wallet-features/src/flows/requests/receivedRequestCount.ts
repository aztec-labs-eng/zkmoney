import {
  approvedContactTags,
  isFromNonContact,
  type ContactRow,
  type PaymentRequest,
} from "@obsidion/front-core/headless"

/**
 * The received requests still waiting on the user, the set Requests counts on its Received tab:
 * open ones from contacts as the feed lists them. Requests from non-contacts are left out. None
 * until the contact book is read, since a requester could be classed wrongly.
 */
export function selectReceivedRequestCount(
  requests: readonly PaymentRequest[],
  {
    contacts,
    contactsCurrent,
    now,
  }: {
    contacts: readonly ContactRow[]
    contactsCurrent: boolean
    now: number
  },
): number {
  if (!contactsCurrent) return 0
  const tags = approvedContactTags(contacts)
  return requests.filter(
    (r) =>
      r.direction === "incoming" &&
      r.status === "pending" &&
      !(r.expiresAt != null && now > r.expiresAt) &&
      !r.unlisted &&
      !isFromNonContact(r, tags),
  ).length
}
