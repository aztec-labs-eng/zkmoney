import { formatUnits } from "viem"
import type { RequestInlinePacket } from "@obsidion/front-core"

/** Human amount string; "" for an any-amount link. */
export function requestAmountDisplay(packet: RequestInlinePacket): string {
  if (packet.amountAtomic <= 0n) return ""
  return formatUnits(packet.amountAtomic, packet.tokenDecimals ?? 6)
}
