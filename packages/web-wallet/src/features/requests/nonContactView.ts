import type { PaymentRequest } from "@obsidion/front-core"
import { relativeTimeLabel } from "../../ui/format"
import { fmt } from "../../lib/fmt"
import copy from "./NonContactRequestsScreen.copy"

export const REQUESTS_PATH = "/requests"
/** Not under `/contacts/:idOrTag`: any tag could match that route. */
export const NON_CONTACT_REQUESTS_PATH = "/requests/non-contacts"

export const requesterHandle = (tag: string) => `@${tag}.zk.money`

/** The Contacts entry's summary line: up to two requesters by name, then a count. */
export function requestersSummary(requests: readonly Pick<PaymentRequest, "contactTag">[]): string {
  const tags = [...new Set(requests.map((r) => r.contactTag))]
  const [first, second] = tags.map(requesterHandle)
  if (tags.length === 1) return fmt(copy.summary.one, { first })
  if (tags.length === 2) return fmt(copy.summary.two, { first, second })
  return fmt(copy.summary.more, { first, second, more: tags.length - 2 })
}

/** A row's second line: the note (or "No note") and how long ago the request arrived. */
export function requestMeta(
  request: Pick<PaymentRequest, "note" | "createdAt">,
  now: number,
): string {
  return `${request.note?.trim() || "No note"} · ${relativeTimeLabel(request.createdAt, now)}`
}
