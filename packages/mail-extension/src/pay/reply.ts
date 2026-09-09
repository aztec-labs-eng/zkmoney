import { formatMinorUnits } from "./money"
import type { InvoiceTerms } from "./types"

/**
 * The plain-text reply that goes back on the invoice thread. Replying is what removes the
 * addressing problem: the invoice's `From:` is the payee, so no handle is ever resolved.
 *
 * Plain text only. A mail client that strips HTML must still leave the link intact.
 */
export function buildReplyBody(invoice: InvoiceTerms, link: string): string {
  const amount = formatMinorUnits(invoice.amount, invoice.currency)
  return [
    `Invoice ${invoice.invoiceRef} for ${amount} is paid and held for you.`,
    "",
    "Claim it here:",
    link,
    "",
    `The page asks you to send one email from ${invoice.fromDomain}. Nothing else is needed.`,
  ].join("\n")
}
