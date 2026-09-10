/**
 * The two halves, held together.
 *
 * The invoice half proves what the SUPPLIER'S OWN DOMAIN signed: an account, an amount and a
 * currency, read out of the bytes the DKIM signature covers. The payout half proves what the
 * PAYMENT PROVIDER signed: that a disposable funding address pays that account, that amount, in that
 * currency. Neither is taken on anybody's word, and this is the comparison that makes paying the
 * deposit address the same act as paying the invoice.
 *
 * Three values, not one. The account alone says nothing about how much: a transfer to the right
 * supplier for one euro names the same IBAN as one for the whole total, and until
 * `duePayoutAttest` published the destination amount that gap was open.
 */

import type { PayoutProof } from "./payoutProof"

export interface InvoiceSide {
  /** `invoice_destination::finalize` over what the leaves read. */
  ibanHash: bigint
  /** The payable total the classifier picked, in minor units, and its currency. */
  amountMinor: bigint
  currency: string
}

export type Join =
  | { agrees: true }
  | { agrees: false; on: "account" | "amount" | "currency"; invoice: string; payout: string }

export function join(invoice: InvoiceSide, payout: PayoutProof): Join {
  if (invoice.ibanHash !== payout.ibanHash) {
    return {
      agrees: false,
      on: "account",
      invoice: `0x${invoice.ibanHash.toString(16)}`,
      payout: `0x${payout.ibanHash.toString(16)}`,
    }
  }
  if (invoice.currency !== payout.currency) {
    return { agrees: false, on: "currency", invoice: invoice.currency, payout: payout.currency }
  }
  if (invoice.amountMinor !== payout.amountMinor) {
    return {
      agrees: false,
      on: "amount",
      invoice: String(invoice.amountMinor),
      payout: String(payout.amountMinor),
    }
  }
  return { agrees: true }
}
