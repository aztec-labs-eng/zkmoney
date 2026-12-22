import {
  approvedContactTags,
  isFromNonContact,
  type ContactRow,
  type PaymentRequest,
} from "@obsidion/front-core/headless"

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
