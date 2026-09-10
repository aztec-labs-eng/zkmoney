/**
 * The two halves, held together.
 *
 * The invoice half proves what the SUPPLIER'S OWN DOMAIN signed: an account, read out of the bytes
 * the DKIM signature covers. The payout half proves what the PAYMENT PROVIDER signed: that a
 * deposit address funds a transfer whose reference is our commitment to this intent and that
 * account. Two checks close it. The accounts must be one hash, proof to proof. The commitment must
 * be the one recomputed here from the intent and the invoice's account, or the proof is about a
 * transfer minted for another invoice to the same supplier.
 *
 * The amount and the currency are NOT here, because the payout circuit publishes neither: the
 * transfer's amount is a decimal in the body that no uniqueness rule reads. It is fixed by the
 * service at create time and checked there, and a page that showed it as agreed would be reporting
 * a comparison no proof made.
 */

import type { PayoutProof } from "./payoutProof"

export interface InvoiceSide {
  /** `invoice_destination::finalize` over what the leaves read, or the printed account hashed. */
  ibanHash: bigint
  /** `payoutCommitment` over this intent and that account, computed here. */
  commitment: bigint
}

export type Join =
  | { agrees: true }
  | { agrees: false; on: "account" | "reference"; invoice: string; payout: string }

const hex = (value: bigint): string => `0x${value.toString(16)}`

export function join(invoice: InvoiceSide, payout: PayoutProof): Join {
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
  return { agrees: true }
}
