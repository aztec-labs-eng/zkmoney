import {
  payerForPaidLink,
  type PaymentRequest,
  type Transaction,
} from "@obsidion/front-core/headless"
import { contactDisplayName } from "../../contacts/contactsView"
import { claimPayer, type ClaimSources } from "../notifications/notificationText"
import { payWayName } from "../payDetails/payWays"

export interface PaidLinkFace {
  payer?: string
  outside: boolean
  method?: string
}

export function paidLinkFace(
  request: PaymentRequest,
  rows: readonly Transaction[],
  claims: ClaimSources,
): PaidLinkFace {
  const paid = payerForPaidLink(request, rows, claims.contacts)
  const payer =
    claimPayer(request, claims) ??
    (paid?.contact ? contactDisplayName(paid.contact) : paid?.displayName)
  if (!request.paidOutside) return { payer, outside: false }
  const way = claims.methods.find((m) => m.id === request.claimedPaid?.method)
  return { payer, outside: true, method: way && payWayName(way) }
}
