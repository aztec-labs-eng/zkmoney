import {
  payerForPaidLink,
  type PaymentRequest,
  type Transaction,
} from "@obsidion/front-core/headless"
import { contactDisplayName } from "../../contacts/contactsView"
import { claimPayer, type ClaimSources } from "../notifications/notificationText"
import { payWayName } from "../payDetails/payWays"
import { fmt } from "../../fmt"
import copy from "../../activity/paidLinkFace.copy"

/** How Activity shows a paid request. */
export interface PaidLinkFace {
  /** The payer by the name the account knows them by, or whose split share a deposit paid. */
  title: string
  /** The way it was paid outside, as "Bank transfer", or what the share's split is for. */
  detail?: string
  /** Paid another way: the money did not come into the account. */
  outside: boolean
}

/**
 * A paid request's face. The payer is the split share's person or the request's contact, else
 * whoever sent the payment that fulfilled it. A link paid another way names that way. A share paid
 * by a deposit names the share and no payer, as anyone with the split's link can pay it.
 */
export function paidLinkFace(
  request: PaymentRequest,
  rows: readonly Transaction[],
  claims: ClaimSources,
): PaidLinkFace {
  const asked = claimPayer(request, claims)
  if (asked && request.split && request.paidByDeposit)
    return { title: fmt(copy.share, { name: asked }), detail: request.note, outside: false }
  const paid = payerForPaidLink(request, rows, claims.contacts)
  const title =
    asked ??
    (paid?.contact ? contactDisplayName(paid.contact) : paid?.displayName) ??
    copy.someoneViaLink
  if (!request.paidOutside) return { title, outside: false }
  const way = claims.methods.find((m) => m.id === request.claimedPaid?.method)
  return { title, outside: true, detail: way && payWayName(way) }
}
