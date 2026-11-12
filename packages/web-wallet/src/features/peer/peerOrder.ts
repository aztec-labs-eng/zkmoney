import type { PeerCashOrder } from "@obsidion/front-core"
import { fmt } from "../../lib/fmt"
import copy from "./peerCash.copy"

/** The order's page on Peer's site. A deposit id is `<escrow>_<number>`. */
export const peerOrderUrl = (depositId: string) =>
  `https://app.peer.xyz/deposit/${depositId.replace("_", "/")}`

/** What a Peer order shows: its status line, the USDC no buyer has taken, and the fiat buyers paid. */
export function peerOrderView(order: PeerCashOrder): {
  status: string
  unsold: bigint
  received: string[]
} {
  const unsold = order.totalAmount - order.filledAmount - order.pendingAmount - order.returnedAmount
  const open = order.state !== "delivered" && order.state !== "returned"
  const partlySold = open && order.filledAmount > 0n && order.pendingAmount === 0n && unsold > 0n
  const paid = new Map<string, number>()
  for (const fill of order.fills) {
    const currency = fill.paidCurrency ?? fill.currency
    if (fill.fiatPaid === undefined || !currency) continue
    paid.set(currency, (paid.get(currency) ?? 0) + fill.fiatPaid)
  }
  return {
    status: partlySold ? copy.partlySold : copy.states[order.state],
    unsold: open ? unsold : 0n,
    received: [...paid].map(([currency, amount]) =>
      fmt(copy.fiat, { amount: amount.toFixed(2), currency }),
    ),
  }
}
