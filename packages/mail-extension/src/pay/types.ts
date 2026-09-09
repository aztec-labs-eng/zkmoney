import type { ExtractedInvoice } from "../invoice/types"

/**
 * The verification lane's verdict, narrowed to what a commitment needs. `VerifyResult` from the
 * DKIM verifier satisfies this structurally, so one can be passed straight in.
 */
export type SenderVerification = {
  fromAddress: string | null
  fromDomain: string | null
  /** A sound signature attributable to the `From:` domain. False means no offer to pay. */
  verifiedSender: boolean
  /** Domain for an ordinary sender, address for freemail, null when nothing may be bound. */
  bindingScope: "domain" | "address" | null
}

/** Exactly what the commitment binds, and nothing else. */
export type InvoiceTerms = {
  /** The `From:` domain, or the full address when the sender is freemail. Lowercased. */
  fromDomain: string
  /** The invoice number as printed. Compared literally, so case and padding matter. */
  invoiceRef: string
  /** Minor units of `currency`, so EUR 500.00 is 50000n. Never a float. */
  amount: bigint
  /** ISO 4217, uppercase. */
  currency: string
}

/** Everything the payer needs to escrow the payment and reply to the thread. */
export type PaymentIntent = {
  terms: InvoiceTerms
  /** What the terms were read from. Carried for display; the commitment binds `terms` alone. */
  extracted: ExtractedInvoice
  /** Names this payment. Public: it rides the link and binds the claimer's challenge. */
  linkId: string
  /** Hides the invoice preimages in the commitment. The payee must learn it to claim. */
  salt: bigint
  commitment: bigint
  claimLink: string
  replyBody: string
}
