/**
 * The two halves, held together.
 *
 * The invoice half proves what the SUPPLIER'S OWN DOMAIN signed: an account and a set of figures,
 * read out of the bytes the DKIM signature covers. The payout half proves what the PAYMENT
 * PROVIDER signed: that a deposit address funds a transfer whose reference is our commitment to
 * this intent and that account, and what that transfer delivers. Four checks close it, in order.
 * The accounts must be one hash, proof to proof. The commitment must be the one recomputed here
 * from the intent and the invoice's account, or the proof is about a transfer minted for another
 * invoice to the same supplier. The payout's amount must be the invoice's figure, and its currency
 * the invoice's currency: under a fixed output the payee receives exactly what the destination
 * names, whatever funded it.
 *
 * Which side of each is proven is the caller's to say. The payout side is always the proof's. The
 * invoice's account and amount are the leaves' where they published them, and the currency rides
 * in the candidate records until the escrow's scorer publishes it at deposit, so here it is what
 * the reader offered.
 */

import type { PayoutStatement } from "./payoutProof"
import { formatMinorUnits } from "./money"

export interface InvoiceSide {
  /** `invoice_destination::finalize` over what the leaves read, or the printed account hashed. */
  ibanHash: bigint
  /** `payoutCommitment` over this intent and that account, computed here. */
  commitment: bigint
  /** The leaves' `max_minor`, the page proof's largest figure, or the total as read. */
  minorUnits: bigint
  /** The invoice's currency as read; no proof on this side publishes one. */
  currency: string
}

export type Join =
  | { agrees: true }
  | {
      agrees: false
      on: "account" | "reference" | "amount" | "currency"
      invoice: string
      payout: string
    }

const hex = (value: bigint): string => `0x${value.toString(16)}`

export function join(invoice: InvoiceSide, payout: PayoutStatement): Join {
  if (invoice.ibanHash !== payout.ibanHash) {
    return {
      agrees: false,
      on: "account",
      invoice: hex(invoice.ibanHash),
      payout: hex(payout.ibanHash),
    }
  }
  if (invoice.commitment !== payout.commitment) {
    return {
      agrees: false,
      on: "reference",
      invoice: hex(invoice.commitment),
      payout: hex(payout.commitment),
    }
  }
  const currency = invoice.currency.toUpperCase()
  if (invoice.minorUnits !== payout.destinationMinor) {
    return {
      agrees: false,
      on: "amount",
      invoice: formatMinorUnits(invoice.minorUnits, currency),
      payout: formatMinorUnits(payout.destinationMinor, payout.destinationCurrency),
    }
  }
  if (currency !== payout.destinationCurrency) {
    return { agrees: false, on: "currency", invoice: currency, payout: payout.destinationCurrency }
  }
  return { agrees: true }
}
