/**
 * Store rows to the wire shape the wallet renders.
 *
 * The one rule this file exists to hold: `amount.parsed` and `amount.proven` stay two fields. A row
 * whose total was read out of a body by the classifier and a row whose total a proof binds to a
 * DKIM-signed message are different claims, and the wallet has to be able to tell which it is about
 * to pay. There is deliberately no single `amount` scalar for a client to reach for by accident.
 *
 * The verification verdict travels whole for the same reason: `absent` is a sender that never
 * signed, `fail` is a signature that did not verify, and a boolean cannot hold both.
 */

import type { DkimVerdict, Provability } from "../mailCore.js"
import type { ProofJobState } from "../pay/proofJob.js"
import type {
  DigestCursor,
  InvoiceRow,
  ProofJobRecord,
  SyncState,
} from "../store/PgInvoiceStore.js"

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null)

export interface InvoiceView {
  messageId: string
  threadId: string | null
  receivedAt: string
  subject: string | null
  from: string | null
  payee: {
    domain: string
    /** No prior settled payment to this domain from this tenant. The digest's first-time flag. */
    firstTime: boolean
    timesPaid: number
    lastPaidAt: string | null
  }
  verification: DkimVerdict
  amount: {
    parsed: { value: string; currency: string; margin: number; candidates: number } | null
    proven: { value: string; currency: string; proofReference: string; provenAt: string } | null
  }
  /**
   * The newest background proof attempt, which is not a result: the result is `amount.proven`, and a
   * job reaches `proven` only once that is written. Null when none was ever queued.
   */
  proof: ProofJobStateView | null
  reference: string | null
  /** The account printed on the invoice, under the same signature as the total. Null when none. */
  payout: {
    iban?: { value: string; country: string }
    ukAccount?: { accountNumber: string; sortCode: string }
  } | null
  dueDate: string | null
  /** Whether the proofs behind the row can close, and why not. Null on a row nobody triaged. */
  provability: Provability | null
  payment: { state: string; txReference: string | null; paidAt: string | null }
}

/** A digest row's proof state: enough to render a spinner and a reason, and nothing more. */
export interface ProofJobStateView {
  jobId: string
  state: ProofJobState
  /** Why it failed. Null in every other state. */
  error: string | null
}

/** One job, whole, for the endpoints that queue and poll one. */
export interface ProofJobView {
  jobId: string
  messageId: string
  state: ProofJobState
  startedAt: string | null
  finishedAt: string | null
  error: string | null
  /** Non-null exactly in `proven`, carrying the circuit's own minor units. */
  proven: { amountMinor: string; currency: string; proofReference: string } | null
}

export function proofJobView(job: ProofJobRecord): ProofJobView {
  return {
    jobId: job.id,
    messageId: job.gmailMessageId,
    state: job.state,
    startedAt: iso(job.startedAt),
    finishedAt: iso(job.finishedAt),
    error: job.error,
    proven: job.proven
      ? {
          amountMinor: job.proven.amountMinor,
          currency: job.proven.currency,
          proofReference: job.proven.proofRef,
        }
      : null,
  }
}

export function invoiceView(row: InvoiceRow): InvoiceView {
  return {
    messageId: row.gmailMessageId,
    threadId: row.gmailThreadId,
    receivedAt: row.receivedAt.toISOString(),
    subject: row.subject,
    from: row.fromAddress,
    payee: {
      domain: row.payee.domain,
      firstTime: row.payee.timesPaid === 0,
      timesPaid: row.payee.timesPaid,
      lastPaidAt: iso(row.payee.lastPaidAt),
    },
    verification: row.verification,
    amount: {
      parsed: row.parsed,
      proven: row.proven
        ? {
            value: row.proven.value,
            currency: row.proven.currency,
            proofReference: row.proven.proofReference,
            provenAt: row.proven.provenAt.toISOString(),
          }
        : null,
    },
    proof: row.proofJob
      ? { jobId: row.proofJob.id, state: row.proofJob.state, error: row.proofJob.error }
      : null,
    reference: row.reference,
    // The number only. A digest is read by people, and the rest of the block is filing detail.
    payout: row.payout
      ? {
          ...(row.payout.iban
            ? { iban: { value: row.payout.iban.value, country: row.payout.iban.country } }
            : {}),
          ...(row.payout.ukAccount ? { ukAccount: row.payout.ukAccount } : {}),
        }
      : null,
    dueDate: row.dueDate,
    provability: row.provability,
    payment: {
      state: row.paymentState,
      txReference: row.paidTxReference,
      paidAt: iso(row.paidAt),
    },
  }
}

export function syncView(sync: SyncState | null) {
  if (!sync) return null
  return {
    historyId: sync.historyId,
    lastScanStartedAt: iso(sync.lastScanStartedAt),
    lastScanOkAt: iso(sync.lastScanOkAt),
    lastError: sync.lastError,
    consecutiveFailures: sync.consecutiveFailures,
    scanning: sync.scanning,
  }
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url")

export function encodeCursor(c: DigestCursor): string {
  return b64(`${c.rank}|${c.receivedAt.toISOString()}|${c.gmailMessageId}`)
}

/** Returns null for anything that does not decode to a rank, a timestamp and a message id. */
export function decodeCursor(raw: string): DigestCursor | null {
  const text = Buffer.from(raw, "base64url").toString("utf8")
  const found = /^(\d+)\|([^|]+)\|(.+)$/.exec(text)
  if (!found) return null
  const receivedAt = new Date(found[2]!)
  if (Number.isNaN(receivedAt.getTime())) return null
  return { rank: Number(found[1]), receivedAt, gmailMessageId: found[3]! }
}
