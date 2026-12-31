import {
  payerForPaidLink,
  type PaymentRequest,
  type Transaction,
} from "@obsidion/front-core/headless"
import { contactDisplayName } from "../../contacts/contactsView"
import { claimPayer, type ClaimSources } from "../notifications/notificationText"
import { payWayName } from "../payDetails/payWays"

/** How Activity shows a paid request: who paid it and, when it was paid another way, how. */
export interface PaidLinkFace {
  /** Whose split share a deposit paid, in the payer's place: the deposit does not say who sent it. */
  shareOf?: string
  /** What the split is for, beside `shareOf`. */
  note?: string
  /** The payer by the name the account knows them by; none when nothing names them. */
  payer?: string
  /** Paid another way: the money did not come into the account. */
  outside: boolean
  /** The way it was paid outside, as "Bank transfer", where the payer said. */
  method?: string
}

/**
 * A paid request link's face. The payer is the split share's person or the request's contact, else
 * whoever sent the payment that fulfilled it. A link paid another way names that way. A share paid by
 * a deposit names the share alone, as anyone with the split's link can pay it.
 */
export function paidLinkFace(
  request: PaymentRequest,
  rows: readonly Transaction[],
  claims: ClaimSources,
): PaidLinkFace {
  const asked = claimPayer(request, claims)
  if (asked && request.split && request.paidByDeposit)
    return { shareOf: asked, note: request.note, outside: false }
  const paid = payerForPaidLink(request, rows, claims.contacts)
  const payer = asked ?? (paid?.contact ? contactDisplayName(paid.contact) : paid?.displayName)
  if (!request.paidOutside) return { payer, outside: false }
  const way = claims.methods.find((m) => m.id === request.claimedPaid?.method)
  return { payer, outside: true, method: way && payWayName(way) }
}
