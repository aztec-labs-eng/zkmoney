import { payeeName } from "../contactName"
import { fmt } from "../fmt"
import copy from "./senderLine.copy"

export function senderLine(
  senderTag: string | undefined,
  contacts: Parameters<typeof payeeName>[0] = [],
): string {
  return senderTag ? fmt(copy.named, { name: payeeName(contacts, senderTag) }) : copy.someone
}
