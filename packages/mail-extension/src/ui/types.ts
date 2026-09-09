/**
 * The seam between the digest UI and the modules that produce its data.
 *
 * `InvoiceRow` is the join of an extraction, a signature verdict and the payee's history, and no
 * producer owns it, so it is declared here. The verification view-model is keyed to the DKIM lane's
 * own outcomes rather than restating them: adding an outcome there fails this file to compile,
 * which is the only reliable guard against the UI quietly showing a stale verdict.
 */
import type { DkimSummaryOutcome } from "../types"
import type { InvoiceConfidence, InvoiceMethod } from "../invoice/types"

/** An amount and its currency. Amounts are decimal strings: money never passes through a float. */
export type Money = {
  amount: string
  currency: string
}

/** Every DKIM outcome that is neither a pass nor evidence of tampering. */
export type UnverifiedOutcome = Exclude<
  DkimSummaryOutcome,
  "verified-and-aligned" | "verified-but-unaligned" | "hash-mismatch"
>

/**
 * What the signature check concluded about the message an invoice was read from.
 *
 * `unaligned` is its own state because it is the fraud case: the signature is valid, but made by a
 * bulk sender rather than the payee, so anyone with an account at that sender can produce it.
 * Folding it into `aligned` is precisely what a spoofer relies on.
 *
 * `tampered` is separated from `unverified` for the mirror-image reason. A rotated selector and an
 * altered body both fail to verify, but one is routine for old mail and the other is an attack in
 * evidence, and one grey pill for both would bury it.
 */
export type VerificationResult =
  | { status: "aligned"; signingDomain: string }
  | { status: "unaligned"; signingDomain: string; payeeDomain: string }
  | { status: "tampered"; payeeDomain: string | null }
  | { status: "unverified"; outcome: UnverifiedOutcome; payeeDomain: string | null }

/** Whether the user has paid this payee before. */
export type PayeeHistory =
  | { kind: "known"; paidCount: number; lastPaidAt: number }
  | { kind: "first-time" }

export type InvoiceRow = {
  id: string
  payeeName: string
  payeeDomain: string
  /** Decimal string at the currency's own precision. */
  amount: string
  /** ISO 4217 code. */
  currency: string
  /** Reference as printed on the invoice, for matching against the paper. */
  reference: string
  verification: VerificationResult
  history: PayeeHistory
  /** How the invoice was read. A regex guess is shown as one; a parsed document is not. */
  extraction?: { method: InvoiceMethod; confidence: InvoiceConfidence }
  /** Subject of the source message, so the user can find it in the mailbox. */
  sourceSubject?: string
}

/**
 * Settlement figures for one payment run.
 *
 * The swap is exact-output: it buys the invoice amounts precisely, which means the input side is a
 * ceiling rather than a price. `maxDebit` leaves the wallet now and `refundEstimate` comes back
 * once the swap settles. Both are always shown: a user debited a figure they never approved is a
 * user lost for good.
 */
export type SettlementQuote = {
  /** Exact amounts the payees receive, one entry per currency in the run. */
  outputs: readonly Money[]
  /** Ceiling on what leaves the wallet, in the funding asset. */
  maxDebit: Money
  /** What the buffer is expected to return after settlement. */
  refundEstimate: Money
  /** Buffer over the expected input, in basis points. */
  bufferBps: number
}

/**
 * Props for {@link DigestScreen}.
 *
 * The screen is fully controlled. Selection, per-item confirmation and the quote live in the host
 * because a payment run has to be auditable: the state deciding what gets paid belongs where it can
 * be logged, not inside a component. {@link useDigestSelection} supplies a ready implementation.
 */
export type DigestScreenProps = {
  rows: readonly InvoiceRow[]
  selectedIds: ReadonlySet<string>
  /** First-time payees the user has confirmed one by one. */
  confirmedIds: ReadonlySet<string>
  /** Quote for the current selection. Null while fetching, or when nothing is selected. */
  quote: SettlementQuote | null
  onToggleSelect: (id: string, selected: boolean) => void
  onToggleConfirm: (id: string, confirmed: boolean) => void
  /** Selects every row that is both verified-aligned and from a known payee. */
  onSelectSafe?: (ids: readonly string[]) => void
  /** Only ever called once every selected first-time payee is confirmed. */
  onPay: (ids: readonly string[]) => void
  /** Blocks the primary action while a run is in flight. */
  submitting?: boolean
  emptyMessage?: string
}
