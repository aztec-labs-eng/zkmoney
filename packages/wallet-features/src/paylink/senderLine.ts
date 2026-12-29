import { payeeName } from "../contactName"
import { fmt } from "../fmt"
import copy from "./senderLine.copy"

/**
 * Who a link says paid it: the creator's verified tag, by the name the account saved for it, else
 * no one by name.
 */
export function senderLine(
  senderTag: string | undefined,
  contacts: Parameters<typeof payeeName>[0] = [],
): string {
  return senderTag ? fmt(copy.named, { name: payeeName(contacts, senderTag) }) : copy.someone
}
