import { buildInvoiceCommitment } from "./commitment"
import { randomField } from "./fields"
import { buildClaimLink, newLinkId } from "./link"
import { toMinorUnits } from "./money"
import { buildReplyBody } from "./reply"
import type { ExtractedInvoice } from "../invoice/types"
import type { InvoiceTerms, PaymentIntent, SenderVerification } from "./types"

export type PaymentIntentOptions = {
  /** Fixed salt and link id, for tests and for rebuilding an intent that was already sent. */
  salt?: bigint
  linkId?: string
  origin?: string
}

/**
 * Turn a verified invoice into everything the payer needs: the commitment to escrow against, the
 * link, and the reply that carries it.
 *
 * The sender gate is here rather than at the call site. An invoice whose signature does not verify,
 * or whose signing domain cannot speak for its `From:`, gets no offer to pay at all: without that
 * gate the extension is a business-email-compromise amplifier that pre-fills the attacker's amount.
 *
 * Extraction confidence is not gated here. The user confirms the amount before this runs, and
 * `isStructuredInvoice` is what the UI gates on.
 */
export function buildPaymentIntent(
  invoice: ExtractedInvoice,
  sender: SenderVerification,
  options: PaymentIntentOptions = {},
): PaymentIntent {
  const terms = { ...invoiceTerms(invoice), fromDomain: payeeIdentifier(sender) }
  const salt = options.salt ?? randomField()
  const linkId = options.linkId ?? newLinkId()
  const commitment = buildInvoiceCommitment({ ...terms, salt })
  const claimLink = buildClaimLink(commitment, linkId, options.origin)

  return {
    terms,
    extracted: invoice,
    linkId,
    salt,
    commitment,
    claimLink,
    replyBody: buildReplyBody(terms, claimLink),
  }
}

/** What the payee hash binds to, per the alignment lane's verdict. */
function payeeIdentifier(sender: SenderVerification): string {
  if (!sender.verifiedSender) throw new Error("sender is not verified: no offer to pay")
  if (sender.bindingScope === null) throw new Error("nothing about this sender may be bound")

  const identifier = sender.bindingScope === "address" ? sender.fromAddress : sender.fromDomain
  if (!identifier) throw new Error(`verification carries no ${sender.bindingScope} to bind`)
  return identifier.toLowerCase()
}

function invoiceTerms(invoice: ExtractedInvoice): Omit<InvoiceTerms, "fromDomain"> {
  const { reference, totalAmount, currency } = invoice
  if (!reference) throw new Error("invoice has no reference to bind")
  if (!currency) throw new Error("invoice has no currency to bind")
  if (!totalAmount) throw new Error("invoice has no amount to bind")

  return { invoiceRef: reference, amount: toMinorUnits(totalAmount, currency), currency }
}
