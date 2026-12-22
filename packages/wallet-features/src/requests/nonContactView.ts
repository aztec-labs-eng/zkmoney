import type { PaymentRequest } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import copy from "./nonContactView.copy"

export const REQUESTS_PATH = "/requests"
export const NON_CONTACT_REQUESTS_PATH = "/requests/non-contacts"

export const requesterHandle = (tag: string) => `@${tag}.zk.money`

export function requestersSummary(requests: readonly Pick<PaymentRequest, "contactTag">[]): string {
  const tags = [...new Set(requests.map((r) => r.contactTag))]
  const [first = "", second = ""] = tags.map(requesterHandle)
  if (tags.length === 1) return fmt(copy.oneRequester, { first })
  if (tags.length === 2) return fmt(copy.twoRequesters, { first, second })
  return fmt(copy.moreRequesters, { first, second, more: tags.length - 2 })
}

export function requestMeta(request: Pick<PaymentRequest, "note">, ago: string): string {
  return fmt(copy.meta, { note: request.note?.trim() || copy.noNote, ago })
}
