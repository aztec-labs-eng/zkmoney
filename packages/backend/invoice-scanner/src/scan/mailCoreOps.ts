/**
 * What the scan loop calls on `mail-core`, in one file.
 *
 * The result TYPES already exist at src/mailCore.ts — they are what the store and the digest API
 * consume, so redeclaring them here would let the two halves of the seam drift. This file adds
 * only the OPERATIONS, which nothing outside the scan loop invokes.
 *
 * Nothing here is implemented in this service. mail-core owns DKIM with DMARC alignment, gateway
 * body-hash repair, MIME parsing and the classifier that picks the payable total; a function in
 * this package that did any of that would be the bug this file exists to prevent.
 */

import type { DkimVerdict, InvoiceExtraction, Provability, RepairOutcome } from "../mailCore.js"
import type { PayoutAddress, UkAccount } from "../pay/payoutDetails.js"

/**
 * What a client read out of an attachment the text classifier cannot see. Taken only when the
 * text parts name no total. The row's DKIM verdict still says whether the bytes it came from are
 * signed, and the payout goes through the same gates as one the classifier picked.
 */
export interface ExtractionHint {
  amount: { value: string; currency: string }
  reference?: string
  /** Printed or electronic form; the service parses it. */
  iban?: string
  ukAccount?: UkAccount
  accountName?: string
  accountOwnerType?: "business" | "individual"
  bankName?: string
  bic?: string
  /** The letterhead's address, which the provider files the account under. */
  address?: Partial<PayoutAddress>
}

/** The bytes to verify and parse, plus the repair that produced them. */
export interface RepairedMessage {
  /** The original bytes when no repair was needed or none worked. */
  raw: Uint8Array
  outcome: RepairOutcome
}

/** The headers the scan loop needs to build a stored row. Not a MIME tree. */
export interface ParsedHeaders {
  subject: string | null
  fromAddress: string | null
  /** RFC 5322 `Date`. Sender-controlled, so ordering prefers Gmail's own receipt time. */
  date: Date | null
  attachmentCount: number
}

export interface MailCoreOps {
  /**
   * Undo an inbound gateway's body edit so the body hash matches what the sender signed. Every
   * message through the target mailbox needs this, so it runs before verification, always.
   */
  repairGatewayBodyHash(raw: Uint8Array): Promise<RepairedMessage>

  /**
   * Verify DKIM and report DMARC alignment. Takes the repaired message rather than raw bytes so
   * the verdict can name the repair that made the hash verify.
   */
  verifyDkim(message: RepairedMessage): Promise<DkimVerdict>

  parseHeaders(raw: Uint8Array): Promise<ParsedHeaders>

  /** `null` when the message is not an invoice at all, as opposed to one whose total went unread. */
  extractInvoice(
    raw: Uint8Array,
    headers: ParsedHeaders,
    hint?: ExtractionHint,
  ): Promise<InvoiceExtraction | null>

  /** Whether the proofs behind this message could close. No proving; milliseconds. */
  triageProvability(message: RepairedMessage, dkim: DkimVerdict): Promise<Provability>
}
