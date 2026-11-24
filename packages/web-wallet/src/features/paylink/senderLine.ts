import copy from "@obsidion/wallet-features/paylink/senderLine.copy"
import { fmt } from "../../lib/fmt"

/** Who a link says paid it: the creator's verified tag, else no one by name. */
export function senderLine(senderTag: string | undefined): string {
  return senderTag ? fmt(copy.named, { tag: senderTag }) : copy.someone
}
