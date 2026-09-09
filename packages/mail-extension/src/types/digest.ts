/**
 * The row the digest shows, joining an extraction, a signature verdict and the payee's history.
 *
 * No producer owns it, which is why it is declared here rather than in the UI. `VerificationResult`
 * is derived from a `DkimVerification` and is keyed to its outcomes, so an outcome added there
 * fails this file to compile rather than quietly showing a stale badge.
 */

import type { DkimSummaryOutcome } from "@obsidion/mail-core"
import type { InvoiceAnchors, InvoiceConfidence } from "./invoice"
import type { CurrencyCode, DecimalString } from "./money"

/** Every DKIM outcome that is neither a pass nor evidence of tampering. */
export type UnverifiedOutcome = Exclude<
  DkimSummaryOutcome,
  "verified-and-aligned" | "verified-but-unaligned" | "hash-mismatch"
>

/**
 * What the signature check concluded about the message an invoice was read from.
 *
 * `unaligned` is its own state because it is the fraud case: the signature is valid but made by a
 * bulk sender rather than the payee, so anyone with an account at that sender can produce it.
 * Folding it into `aligned` is precisely what a spoofer relies on.
 *
 * `tampered` is separate from `unverified` for the mirror-image reason. A rotated selector and an
 * altered body both fail to verify, but one is routine for old mail and the other is an attack in
 * evidence, and one grey pill for both would bury it.
 */
export type VerificationResult =
  | { readonly status: "aligned"; readonly signingDomain: string; readonly approximated: boolean }
  | {
      readonly status: "unaligned"
      readonly signingDomain: string
      readonly payeeDomain: string
    }
  | { readonly status: "tampered"; readonly payeeDomain: string | null }
  | {
      readonly status: "unverified"
      readonly outcome: UnverifiedOutcome
      readonly payeeDomain: string | null
    }

/** Whether the user has paid this payee before. */
export type PayeeHistory =
  | { readonly kind: "known"; readonly paidCount: number; readonly lastPaidAt: number }
  | { readonly kind: "first-time" }

export interface InvoiceRow {
  /** Stable across rescans. The Gmail message id. */
  readonly id: string
  /** Seller name as printed on the invoice. Unauthenticated: never the basis of a decision. */
  readonly payeeName: string
  /** The verified From domain. What `verification` speaks about. */
  readonly payeeDomain: string
  readonly amount: DecimalString
  readonly currency: CurrencyCode
  /** Reference as printed, for matching against the paper. */
  readonly reference: string
  readonly verification: VerificationResult
  readonly history: PayeeHistory
  /** How each field was read. A guess is shown as one; a parsed document is not. */
  readonly anchors: InvoiceAnchors
  readonly confidence: InvoiceConfidence
  /** Subject of the source message, so the user can find it in the mailbox. */
  readonly sourceSubject?: string
}
