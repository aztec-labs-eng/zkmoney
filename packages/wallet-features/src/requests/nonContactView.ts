import type { PaymentRequest } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import copy from "./nonContactView.copy"

export const REQUESTS_PATH = "/requests"
/** Not under `/contacts/:idOrTag`: any tag could match that route. */
export const NON_CONTACT_REQUESTS_PATH = "/requests/non-contacts"

export const requesterHandle = (tag: string) => `@${tag}.zk.money`

/** The Contacts entry's summary line: up to two requesters by name, then a count. */
export function requestersSummary(requests: readonly Pick<PaymentRequest, "contactTag">[]): string {
  const tags = [...new Set(requests.map((r) => r.contactTag))]
  const [first = "", second = ""] = tags.map(requesterHandle)
  if (tags.length === 1) return fmt(copy.oneRequester, { first })
  if (tags.length === 2) return fmt(copy.twoRequesters, { first, second })
  return fmt(copy.moreRequesters, { first, second, more: tags.length - 2 })
}

/**
 * A row's second line: the note (or "No note") and how long ago the request arrived, which the
 * front words from the request's `createdAt`.
 */
export function requestMeta(request: Pick<PaymentRequest, "note">, ago: string): string {
  return fmt(copy.meta, { note: request.note?.trim() || copy.noNote, ago })
}
