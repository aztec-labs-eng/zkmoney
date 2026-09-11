/**
 * The vocabulary this service shares with `@obsidion/mail-core`, the package that owns DKIM
 * verification with DMARC alignment, inbound-gateway body repair, MIME parsing and invoice
 * extraction. Nothing here is implemented in this package — a function in this service that verified
 * a signature or picked a total would be the bug this file exists to prevent. The operations the
 * scan loop calls live in src/scan/mailCoreOps.ts; these are the results every other lane stores and
 * renders.
 *
 * Two facts from the target mailbox shape the types. Every message arrives with a broken body hash
 * because the inbound gateway appends a fixed footer, so repair is reported beside the verdict
 * rather than hidden inside a pass. And the payable total is chosen by a classifier over every
 * currency figure in the body, so an amount carries the margin and candidate count it won by.
 */

/** What repairing the gateway's body edit did, whether or not it was needed. */
export interface RepairOutcome {
  attempted: boolean
  /** Names the repair that made the body hash verify; null when none was applied. */
  applied: string | null
}

/**
 * `pass` means the signature verified AND `aligned` says whether the signing domain matches the
 * From domain — an unaligned pass is not the sender's word, so the two never collapse into one flag.
 */
export type DkimVerdict =
  | {
      status: "pass"
      signingDomain: string
      selector: string
      aligned: boolean
      repair: RepairOutcome
    }
  | { status: "fail"; signingDomain: string | null; reason: string; repair: RepairOutcome }
  /** No DKIM signature at all, which is not the same as one that failed. */
  | { status: "absent" }
  | { status: "error"; reason: string }

import type { PayoutHints } from "./pay/payoutDetails.js"

/**
 * Whether the proofs behind a row can close, from the one triage the extension's card also runs.
 * Imported from the extension's source the way the prover service imports its pipeline: the mirrors
 * it runs — the leaf planner, the sweep, the page scanner — live beside the circuits they mirror.
 */
export type {
  Provability,
  ProvabilityLevel,
} from "../../../mail-extension/src/prove/provability.js"
import type { Provability } from "../../../mail-extension/src/prove/provability.js"

/** An amount the classifier READ out of a body. Never a proof. Exact decimal string, never a float. */
export interface ParsedAmount {
  value: string
  /** ISO 4217. */
  currency: string
  /** Score gap to the runner-up candidate. A thin margin is what the digest flags for review. */
  margin: number
  /** How many figures the classifier scored, so a pick from one candidate is visibly cheap. */
  candidates: number
}

/** An amount a proof BINDS. Written by the prover service, never inferred from a parsed amount. */
export interface ProvenAmount {
  value: string
  currency: string
  proofReference: string
}

export interface InvoiceExtraction {
  /** The payee's domain, from the verified sender. Drives the tenant's first-time-payee flag. */
  payeeDomain: string
  /** Null when no candidate cleared the margin: the digest shows the message, not a guessed total. */
  amount: ParsedAmount | null
  reference: string | null
  /** ISO date, as printed on the invoice. */
  dueDate: string | null
  /**
   * The remittance details printed on the invoice - the "please pay to" block. Covered by the same
   * signature as the amount, so a supplier is asked for nothing and a payout has a signed
   * destination. Null when the invoice carried no labelled account number.
   */
  payout: PayoutHints | null
}

/** One scanned message, ready to store. */
export interface ScannedInvoice {
  gmailMessageId: string
  gmailThreadId: string | null
  receivedAt: Date
  subject: string | null
  fromAddress: string | null
  dkim: DkimVerdict
  extraction: InvoiceExtraction
  /** Absent where the caller did not triage; the store keeps NULL, which the digest ranks unknown. */
  provability?: Provability
}

export interface MailboxScanInput {
  tenantId: string
  mailbox: string
  /** Gmail history cursor the last successful scan ended on; null on a first scan. */
  sinceHistoryId: string | null
  /** One-off search, widening the configured one. Forces a full pass: history has no query. */
  queryOverride?: string
}

export interface MailboxScanResult {
  invoices: ScannedInvoice[]
  historyId: string
}

/** The scan loop as the digest API sees it: one call, a cursor back, a throw when it failed. */
export interface MailboxScanner {
  scan(input: MailboxScanInput): Promise<MailboxScanResult>
}
