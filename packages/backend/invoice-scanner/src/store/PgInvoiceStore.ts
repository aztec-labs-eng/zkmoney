/**
 * PgInvoiceStore — every read and write behind the digest API.
 *
 * Two invariants shape the whole file.
 *
 * Money is an exact decimal string end to end: NUMERIC columns, string parameters, and `::text` on
 * every read, so no total ever passes through a JS number.
 *
 * What the classifier READ and what a proof BINDS are separate columns and separate return values,
 * all the way to the caller. The store never fills one from the other and never offers a single
 * "the amount" — the client is required to know which it is looking at.
 */

import type { Pool, PoolClient } from "pg"

import type {
  DkimVerdict,
  ParsedAmount,
  Provability,
  ProvenAmount,
  ScannedInvoice,
} from "../mailCore.js"
import type { PayoutHints } from "../pay/payoutDetails.js"
import type { ProofJob, ProofJobState, ProvenInvoice } from "../pay/proofJob.js"
import { assertCurrency, assertExactDecimal } from "./exactDecimal.js"
import { CredentialStoreUnavailable } from "./storeUnavailable.js"

export type PaymentState = "unpaid" | "paid" | "ignored"

export const PAYMENT_STATES: readonly PaymentState[] = ["unpaid", "paid", "ignored"]

/** A stored job, plus the attempt count the runner needs and the digest does not. */
export interface ProofJobRecord extends ProofJob {
  attempts: number
}

/**
 * What one finished proof writes. The circuit publishes minor units and the digest renders a
 * decimal, so both are stated by the caller that decoded them — the store never derives one from
 * the other, because a currency's minor-unit exponent is not a database's to guess.
 */
export interface ProvenTotal extends ProvenInvoice {
  value: string
}

export type EnqueueProofOutcome =
  | { result: "queued"; job: ProofJobRecord }
  /** A job for this invoice was already queued or running. Proving twice buys nothing. */
  | { result: "joined"; job: ProofJobRecord }
  | { result: "unknown-invoice" }

export interface Tenant {
  id: string
  mailbox: string
  displayName: string | null
  disabled: boolean
}

/** The public key a tenant's requests are signed under, as the operator registered it. */
export interface TenantCredential {
  /** Ed25519 public key, 32 bytes base64url. */
  publicKey: string
  registeredAt: Date
}

export interface SyncState {
  historyId: string | null
  lastScanStartedAt: Date | null
  lastScanOkAt: Date | null
  lastError: string | null
  consecutiveFailures: number
  scanning: boolean
}

/** The tenant's history with one payee. `timesPaid` 0 is the first-time payee the digest must flag. */
export interface PayeeStanding {
  domain: string
  timesPaid: number
  firstPaidAt: Date | null
  lastPaidAt: Date | null
}

export interface InvoiceRow {
  gmailMessageId: string
  gmailThreadId: string | null
  receivedAt: Date
  subject: string | null
  fromAddress: string | null
  payee: PayeeStanding
  verification: DkimVerdict
  /** What the classifier read out of the body. Never a proof. */
  parsed: ParsedAmount | null
  reference: string | null
  dueDate: string | null
  /** The remittance block on the invoice. Signed by the payee's domain, like the total beside it. */
  payout: PayoutHints | null
  /** Whether the proofs behind the row can close. Null on a row nobody triaged. */
  provability: Provability | null
  /** What a proof binds. Null until the prover service writes it. Never inferred from `parsed`. */
  proven: (ProvenAmount & { provenAt: Date }) | null
  /** The newest background proof attempt for this message. Null when none was ever queued. */
  proofJob: { id: string; state: ProofJobState; error: string | null } | null
  paymentState: PaymentState
  paidTxReference: string | null
  paidAt: Date | null
  firstSeenAt: Date
}

/** One currency's running total across the filtered set, summed in Postgres so it stays exact. */
export interface CurrencyTotal {
  currency: string
  total: string
  count: number
}

export interface DigestCursor {
  /** The row's place in the provability order, so a page boundary inside a section holds. */
  rank: number
  receivedAt: Date
  gmailMessageId: string
}

export interface DigestQuery {
  states?: PaymentState[]
  limit: number
  cursor?: DigestCursor
}

export interface DigestPage {
  invoices: InvoiceRow[]
  nextCursor: DigestCursor | null
}

export type MarkPaidOutcome =
  | { result: "paid"; payee: PayeeStanding }
  | { result: "already-paid"; txReference: string }
  /** Already settled against a DIFFERENT transaction. Overwriting would erase the audit trail. */
  | { result: "conflict"; txReference: string }
  | { result: "not-found" }

export type ScanStart =
  | { result: "started"; mailbox: string; sinceHistoryId: string | null }
  | { result: "busy"; leaseUntil: Date }
  | { result: "unknown-tenant" }

type InvoiceDbRow = {
  gmail_message_id: string
  gmail_thread_id: string | null
  received_at: Date
  subject: string | null
  from_address: string | null
  payee_domain: string
  dkim_status: string
  dkim_signing_domain: string | null
  dkim_selector: string | null
  dkim_aligned: boolean | null
  dkim_detail: string | null
  repair_attempted: boolean
  repair_applied: string | null
  parsed_amount: string | null
  parsed_currency: string | null
  parsed_reference: string | null
  parsed_due_date: string | null
  classifier_margin: number | null
  classifier_candidates: number | null
  proven_amount: string | null
  proven_currency: string | null
  proof_reference: string | null
  proven_at: Date | null
  payment_state: PaymentState
  paid_tx_reference: string | null
  paid_at: Date | null
  first_seen_at: Date
  parsed_payout: PayoutHints | null
  provability: Provability | null
  provability_rank: number
  proof_job_id: string | null
  proof_job_state: ProofJobState | null
  proof_job_error: string | null
  payee_times_paid: number | null
  payee_first_paid_at: Date | null
  payee_last_paid_at: Date | null
}

/**
 * The digest's order: what can be proved in full first, then in part, then what nobody triaged,
 * then what cannot be proved. One expression, used for the sort and for the cursor's bound.
 */
const PROVABILITY_RANK = `CASE i.provability->>'level'
  WHEN 'full' THEN 0 WHEN 'partial' THEN 1 WHEN 'none' THEN 3 ELSE 2 END`

/** The column list every invoice read shares, with money cast to text at the boundary. */
const INVOICE_COLUMNS = `
  i.gmail_message_id, i.gmail_thread_id, i.received_at, i.subject, i.from_address, i.payee_domain,
  i.dkim_status, i.dkim_signing_domain, i.dkim_selector, i.dkim_aligned, i.dkim_detail,
  i.repair_attempted, i.repair_applied,
  i.parsed_amount::text AS parsed_amount, i.parsed_currency, i.parsed_reference,
  to_char(i.parsed_due_date, 'YYYY-MM-DD') AS parsed_due_date,
  i.classifier_margin, i.classifier_candidates,
  i.parsed_payout, i.provability, ${PROVABILITY_RANK} AS provability_rank,
  i.proven_amount::text AS proven_amount, i.proven_currency, i.proof_reference, i.proven_at,
  i.payment_state, i.paid_tx_reference, i.paid_at, i.first_seen_at,
  j.id AS proof_job_id, j.state AS proof_job_state, j.error AS proof_job_error,
  h.paid_count AS payee_times_paid, h.first_paid_at AS payee_first_paid_at,
  h.last_paid_at AS payee_last_paid_at`

/** The newest proof attempt for each row. One per invoice, so the digest shows the live one. */
const LATEST_PROOF_JOB = `
  LEFT JOIN LATERAL (
    SELECT p.id, p.state, p.error
      FROM proof_jobs p
     WHERE p.tenant_id = i.tenant_id AND p.gmail_message_id = i.gmail_message_id
     ORDER BY p.queued_at DESC
     LIMIT 1
  ) j ON TRUE`

const PROOF_JOB_COLUMNS = `
  id, tenant_id, gmail_message_id, state, attempts, started_at, finished_at, error,
  proven_amount_minor::text AS proven_amount_minor, proven_currency, proof_reference`

type ProofJobDbRow = {
  id: string
  tenant_id: string
  gmail_message_id: string
  state: ProofJobState
  attempts: number
  started_at: Date | null
  finished_at: Date | null
  error: string | null
  proven_amount_minor: string | null
  proven_currency: string | null
  proof_reference: string | null
}

function toProofJob(r: ProofJobDbRow): ProofJobRecord {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    gmailMessageId: r.gmail_message_id,
    state: r.state,
    attempts: r.attempts,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    error: r.error,
    proven:
      r.proven_amount_minor !== null && r.proven_currency !== null && r.proof_reference !== null
        ? {
            amountMinor: r.proven_amount_minor,
            currency: r.proven_currency,
            proofRef: r.proof_reference,
          }
        : null,
  }
}

/**
 * Rebuild the discriminated verdict from its columns. Reading is where the shape has to be restored
 * — a row that came back as four loose nullable fields would let a caller treat 'absent' as 'pass'
 * by forgetting a check.
 */
function toVerdict(r: InvoiceDbRow): DkimVerdict {
  const repair = { attempted: r.repair_attempted, applied: r.repair_applied }
  switch (r.dkim_status) {
    case "pass":
      return {
        status: "pass",
        signingDomain: r.dkim_signing_domain ?? "",
        selector: r.dkim_selector ?? "",
        aligned: r.dkim_aligned ?? false,
        repair,
      }
    case "fail":
      return {
        status: "fail",
        signingDomain: r.dkim_signing_domain,
        reason: r.dkim_detail ?? "unspecified",
        repair,
      }
    case "absent":
      return { status: "absent" }
    default:
      return { status: "error", reason: r.dkim_detail ?? "unspecified" }
  }
}

function toInvoiceRow(r: InvoiceDbRow): InvoiceRow {
  return {
    gmailMessageId: r.gmail_message_id,
    gmailThreadId: r.gmail_thread_id,
    receivedAt: r.received_at,
    subject: r.subject,
    fromAddress: r.from_address,
    payee: {
      domain: r.payee_domain,
      timesPaid: r.payee_times_paid ?? 0,
      firstPaidAt: r.payee_first_paid_at,
      lastPaidAt: r.payee_last_paid_at,
    },
    verification: toVerdict(r),
    parsed:
      r.parsed_amount !== null && r.parsed_currency !== null
        ? {
            value: r.parsed_amount,
            currency: r.parsed_currency,
            margin: r.classifier_margin ?? 0,
            candidates: r.classifier_candidates ?? 0,
          }
        : null,
    reference: r.parsed_reference,
    dueDate: r.parsed_due_date,
    payout: r.parsed_payout ?? null,
    provability: r.provability ?? null,
    proven:
      r.proven_amount !== null && r.proven_currency !== null && r.proven_at !== null
        ? {
            value: r.proven_amount,
            currency: r.proven_currency,
            proofReference: r.proof_reference ?? "",
            provenAt: r.proven_at,
          }
        : null,
    proofJob: r.proof_job_id
      ? { id: r.proof_job_id, state: r.proof_job_state as ProofJobState, error: r.proof_job_error }
      : null,
    paymentState: r.payment_state,
    paidTxReference: r.paid_tx_reference,
    paidAt: r.paid_at,
    firstSeenAt: r.first_seen_at,
  }
}

/** Validate before the parameters are built, so a bad amount never reaches a NUMERIC cast. */
function checkedAmount(a: ParsedAmount | null, label: string): ParsedAmount | null {
  if (!a) return null
  assertExactDecimal(a.value, `${label}.value`)
  assertCurrency(a.currency, `${label}.currency`)
  return a
}

/**
 * The one UPDATE that fills the proven columns, shared by the prover service's direct write and by
 * a finished job. Takes a pool or a client so a job can move the invoice inside its own transaction.
 */
async function writeProof(
  db: Pick<Pool, "query">,
  tenantId: string,
  gmailMessageId: string,
  proof: ProvenAmount,
): Promise<boolean> {
  assertExactDecimal(proof.value, "proof.value")
  assertCurrency(proof.currency, "proof.currency")
  const result = await db.query(
    `UPDATE invoices
        SET proven_amount = $3::numeric, proven_currency = $4, proof_reference = $5,
            proven_at = now(), updated_at = now()
      WHERE tenant_id = $1 AND gmail_message_id = $2`,
    [tenantId, gmailMessageId, proof.value, proof.currency, proof.proofReference],
  )
  return (result.rowCount ?? 0) > 0
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK")
  } catch {
    // A teardown failure on a broken connection must not displace the error that aborted the tx.
  }
}

export class PgInvoiceStore {
  constructor(private readonly pool: Pool) {}

  /** Get-or-create a tenant and its sync row together: a tenant without a cursor row cannot scan. */
  async upsertTenant(input: { id: string; mailbox: string; displayName?: string }): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      await client.query(
        `INSERT INTO tenants (id, mailbox, display_name) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET mailbox = EXCLUDED.mailbox, display_name = EXCLUDED.display_name`,
        [input.id, input.mailbox, input.displayName ?? null],
      )
      await client.query(
        `INSERT INTO tenant_sync_state (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`,
        [input.id],
      )
      await client.query("COMMIT")
    } catch (err) {
      await rollbackQuietly(client)
      throw err
    } finally {
      client.release()
    }
  }

  /**
   * The gate's tenant lookup. A read failure here is the store being down, not a bad credential —
   * the caller must be able to answer 503 rather than 401.
   */
  async tenantForCredential(id: string): Promise<Tenant | null> {
    let rows
    try {
      rows = await this.pool.query(
        `SELECT id, mailbox, display_name, disabled_at FROM tenants WHERE id = $1`,
        [id],
      )
    } catch (err) {
      throw new CredentialStoreUnavailable("tenant lookup", err)
    }
    if (rows.rows.length === 0) return null
    const r = rows.rows[0] as {
      id: string
      mailbox: string
      display_name: string | null
      disabled_at: Date | null
    }
    return {
      id: r.id,
      mailbox: r.mailbox,
      displayName: r.display_name,
      disabled: r.disabled_at !== null,
    }
  }

  /** The registered key, or null when none is. A read failure is the store being down, not a bad credential. */
  async credentialPublicKey(tenantId: string): Promise<string | null> {
    let rows
    try {
      rows = await this.pool.query(`SELECT credential_public_key FROM tenants WHERE id = $1`, [
        tenantId,
      ])
    } catch (err) {
      throw new CredentialStoreUnavailable("credential lookup", err)
    }
    const r = rows.rows[0] as { credential_public_key: string | null } | undefined
    return r?.credential_public_key ?? null
  }

  /** Operator-only. Replaces any earlier key; null when the tenant does not exist. */
  async registerCredential(tenantId: string, publicKey: string): Promise<TenantCredential | null> {
    const rows = await this.pool.query(
      `UPDATE tenants SET credential_public_key = $2, credential_registered_at = now()
        WHERE id = $1
        RETURNING credential_public_key, credential_registered_at`,
      [tenantId, publicKey],
    )
    const r = rows.rows[0] as
      | { credential_public_key: string; credential_registered_at: Date }
      | undefined
    return r
      ? { publicKey: r.credential_public_key, registeredAt: r.credential_registered_at }
      : null
  }

  /**
   * Spends one credential nonce. False when it was already spent, which is a replay. Expired rows
   * are pruned in the same statement, so the table stays the size of one window.
   */
  async consumeCredentialNonce(tenantId: string, nonce: string, expiresAt: Date): Promise<boolean> {
    let rows
    try {
      rows = await this.pool.query(
        `WITH pruned AS (DELETE FROM tenant_credential_nonces WHERE expires_at < now())
         INSERT INTO tenant_credential_nonces (tenant_id, nonce, expires_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, nonce) DO NOTHING
         RETURNING nonce`,
        [tenantId, nonce, expiresAt],
      )
    } catch (err) {
      throw new CredentialStoreUnavailable("credential nonce", err)
    }
    return rows.rows.length === 1
  }

  async syncState(tenantId: string): Promise<SyncState | null> {
    const rows = await this.pool.query(
      `SELECT history_id, last_scan_started_at, last_scan_ok_at, last_error, consecutive_failures,
              (scan_lease_until IS NOT NULL AND scan_lease_until > now()) AS scanning
         FROM tenant_sync_state WHERE tenant_id = $1`,
      [tenantId],
    )
    if (rows.rows.length === 0) return null
    const r = rows.rows[0]
    return {
      historyId: r.history_id,
      lastScanStartedAt: r.last_scan_started_at,
      lastScanOkAt: r.last_scan_ok_at,
      lastError: r.last_error,
      consecutiveFailures: r.consecutive_failures,
      scanning: r.scanning,
    }
  }

  /**
   * Take the scan lease and report the cursor to resume from. A conditional UPDATE, so two
   * simultaneous triggers cannot both walk the same history window; the loser is told `busy`
   * rather than queued, because a queued duplicate scan has nothing new to find.
   */
  async beginScan(tenantId: string, leaseSeconds: number): Promise<ScanStart> {
    const taken = await this.pool.query(
      `UPDATE tenant_sync_state s
          SET last_scan_started_at = now(),
              scan_lease_until = now() + make_interval(secs => $2::double precision)
         FROM tenants t
        WHERE s.tenant_id = $1 AND t.id = s.tenant_id AND t.disabled_at IS NULL
          AND (s.scan_lease_until IS NULL OR s.scan_lease_until <= now())
      RETURNING s.history_id, t.mailbox`,
      [tenantId, leaseSeconds],
    )
    if (taken.rows.length > 0) {
      return {
        result: "started",
        mailbox: taken.rows[0].mailbox,
        sinceHistoryId: taken.rows[0].history_id,
      }
    }
    const existing = await this.pool.query(
      `SELECT scan_lease_until FROM tenant_sync_state WHERE tenant_id = $1`,
      [tenantId],
    )
    const leaseUntil = existing.rows[0]?.scan_lease_until as Date | undefined
    if (leaseUntil && leaseUntil > new Date()) return { result: "busy", leaseUntil }
    // No row, or a tenant the UPDATE skipped because it is disabled. The gate refuses a disabled
    // tenant first, so only the missing-row case reaches here in practice.
    return { result: "unknown-tenant" }
  }

  /** Advance the cursor and clear the failure streak. Only a completed scan may move history_id. */
  async finishScan(tenantId: string, historyId: string): Promise<void> {
    await this.pool.query(
      `UPDATE tenant_sync_state
          SET history_id = $2, last_scan_ok_at = now(), last_error = NULL,
              consecutive_failures = 0, scan_lease_until = NULL
        WHERE tenant_id = $1`,
      [tenantId, historyId],
    )
  }

  /** Release the lease, keep the cursor where it was, and count the failure for alerting. */
  async failScan(tenantId: string, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE tenant_sync_state
          SET last_error = $2, consecutive_failures = consecutive_failures + 1,
              scan_lease_until = NULL
        WHERE tenant_id = $1`,
      [tenantId, error.slice(0, 2000)],
    )
  }

  /**
   * Record a scanned message. Re-scanning overwrites what was FOUND — verdict, repair, extraction —
   * and never what the tenant DECIDED: payment state, the proof and first_seen_at are absent from
   * the SET list on purpose. Returns whether the row is new, which is what a scan reports as found.
   */
  async upsertScanned(tenantId: string, msg: ScannedInvoice): Promise<{ inserted: boolean }> {
    const parsed = checkedAmount(msg.extraction.amount, "extraction.amount")
    const d = msg.dkim
    const repair =
      d.status === "pass" || d.status === "fail" ? d.repair : { attempted: false, applied: null }
    const result = await this.pool.query(
      `INSERT INTO invoices (
         tenant_id, gmail_message_id, gmail_thread_id, payee_domain, subject, from_address, received_at,
         dkim_status, dkim_signing_domain, dkim_selector, dkim_aligned, dkim_detail,
         repair_attempted, repair_applied,
         parsed_amount, parsed_currency, parsed_reference, parsed_due_date,
         classifier_margin, classifier_candidates, parsed_payout, provability)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               $15::numeric, $16, $17, $18::date, $19, $20, $21::jsonb, $22::jsonb)
       ON CONFLICT (tenant_id, gmail_message_id) DO UPDATE SET
         gmail_thread_id = EXCLUDED.gmail_thread_id,
         payee_domain = EXCLUDED.payee_domain,
         subject = EXCLUDED.subject,
         from_address = EXCLUDED.from_address,
         received_at = EXCLUDED.received_at,
         dkim_status = EXCLUDED.dkim_status,
         dkim_signing_domain = EXCLUDED.dkim_signing_domain,
         dkim_selector = EXCLUDED.dkim_selector,
         dkim_aligned = EXCLUDED.dkim_aligned,
         dkim_detail = EXCLUDED.dkim_detail,
         repair_attempted = EXCLUDED.repair_attempted,
         repair_applied = EXCLUDED.repair_applied,
         parsed_amount = EXCLUDED.parsed_amount,
         parsed_currency = EXCLUDED.parsed_currency,
         parsed_reference = EXCLUDED.parsed_reference,
         parsed_due_date = EXCLUDED.parsed_due_date,
         classifier_margin = EXCLUDED.classifier_margin,
         classifier_candidates = EXCLUDED.classifier_candidates,
         parsed_payout = EXCLUDED.parsed_payout,
         provability = EXCLUDED.provability,
         updated_at = now()
       RETURNING (xmax = 0) AS inserted`,
      [
        tenantId,
        msg.gmailMessageId,
        msg.gmailThreadId,
        msg.extraction.payeeDomain.toLowerCase(),
        msg.subject,
        msg.fromAddress,
        msg.receivedAt,
        d.status,
        d.status === "pass" || d.status === "fail" ? d.signingDomain : null,
        d.status === "pass" ? d.selector : null,
        d.status === "pass" ? d.aligned : null,
        d.status === "fail" || d.status === "error" ? d.reason : null,
        repair.attempted,
        repair.applied,
        parsed?.value ?? null,
        parsed?.currency ?? null,
        msg.extraction.reference,
        msg.extraction.dueDate,
        parsed?.margin ?? null,
        parsed?.candidates ?? null,
        msg.extraction.payout ? JSON.stringify(msg.extraction.payout) : null,
        msg.provability ? JSON.stringify(msg.provability) : null,
      ],
    )
    return { inserted: result.rows[0].inserted === true }
  }

  /** The prover service's write. Deliberately cannot touch the parsed columns. */
  async recordProof(
    tenantId: string,
    gmailMessageId: string,
    proof: ProvenAmount,
  ): Promise<boolean> {
    return writeProof(this.pool, tenantId, gmailMessageId, proof)
  }

  /**
   * Queue a background proof of one invoice, or hand back the job already doing it.
   *
   * Idempotent by the live-job index rather than by the caller behaving: a second click, a retried
   * request and two browsers all join the first job, because proving is minutes of CPU and two
   * proofs of one message are the same proof.
   */
  async enqueueProof(
    tenantId: string,
    gmailMessageId: string,
    id: string,
  ): Promise<EnqueueProofOutcome> {
    const inserted = await this.pool.query(
      `INSERT INTO proof_jobs (id, tenant_id, gmail_message_id)
       SELECT $3, $1, $2 FROM invoices WHERE tenant_id = $1 AND gmail_message_id = $2
       ON CONFLICT (tenant_id, gmail_message_id) WHERE state IN ('queued', 'proving') DO NOTHING
       RETURNING ${PROOF_JOB_COLUMNS}`,
      [tenantId, gmailMessageId, id],
    )
    if (inserted.rows.length > 0) {
      return { result: "queued", job: toProofJob(inserted.rows[0] as ProofJobDbRow) }
    }
    const live = await this.pool.query(
      `SELECT ${PROOF_JOB_COLUMNS} FROM proof_jobs
        WHERE tenant_id = $1 AND gmail_message_id = $2 AND state IN ('queued', 'proving')`,
      [tenantId, gmailMessageId],
    )
    if (live.rows.length > 0) {
      return { result: "joined", job: toProofJob(live.rows[0] as ProofJobDbRow) }
    }
    // The insert selected no invoice: nothing to prove, as against nothing to add.
    return { result: "unknown-invoice" }
  }

  /** One job, scoped to the tenant that owns it — a job id from another mailbox reads as missing. */
  async proofJob(tenantId: string, id: string): Promise<ProofJobRecord | null> {
    const rows = await this.pool.query(
      `SELECT ${PROOF_JOB_COLUMNS} FROM proof_jobs WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    )
    return rows.rows.length ? toProofJob(rows.rows[0] as ProofJobDbRow) : null
  }

  /** The newest attempt for one message, which is what a digest row reports. */
  async latestProofJob(tenantId: string, gmailMessageId: string): Promise<ProofJobRecord | null> {
    const rows = await this.pool.query(
      `SELECT ${PROOF_JOB_COLUMNS} FROM proof_jobs
        WHERE tenant_id = $1 AND gmail_message_id = $2
        ORDER BY queued_at DESC LIMIT 1`,
      [tenantId, gmailMessageId],
    )
    return rows.rows.length ? toProofJob(rows.rows[0] as ProofJobDbRow) : null
  }

  /**
   * Take the oldest queued job. The claim is the transition — one UPDATE, SKIP LOCKED — so two
   * runners cannot both spend minutes proving the same message, and the attempt is counted here
   * rather than on success, which is what makes a job that dies mid-proof converge on failing.
   */
  async claimProofJob(): Promise<ProofJobRecord | null> {
    const rows = await this.pool.query(
      `UPDATE proof_jobs
          SET state = 'proving', attempts = attempts + 1, started_at = now(),
              error = NULL, updated_at = now()
        WHERE id = (SELECT id FROM proof_jobs WHERE state = 'queued'
                     ORDER BY queued_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${PROOF_JOB_COLUMNS}`,
    )
    return rows.rows.length ? toProofJob(rows.rows[0] as ProofJobDbRow) : null
  }

  /**
   * The proof landed. The job and the invoice move together, so a digest can never show a proven
   * job beside an unproven total.
   */
  async finishProofJob(id: string, total: ProvenTotal): Promise<boolean> {
    assertExactDecimal(total.value, "total.value")
    assertExactDecimal(total.amountMinor, "total.amountMinor")
    assertCurrency(total.currency, "total.currency")
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      const moved = await client.query(
        `UPDATE proof_jobs
            SET state = 'proven', proven_amount_minor = $2::numeric, proven_currency = $3,
                proof_reference = $4, finished_at = now(), error = NULL, updated_at = now()
          WHERE id = $1 AND state = 'proving'
        RETURNING tenant_id, gmail_message_id`,
        [id, total.amountMinor, total.currency, total.proofRef],
      )
      if (moved.rows.length === 0) {
        await client.query("COMMIT")
        return false
      }
      const row = moved.rows[0] as { tenant_id: string; gmail_message_id: string }
      await writeProof(client, row.tenant_id, row.gmail_message_id, {
        value: total.value,
        currency: total.currency,
        proofReference: total.proofRef,
      })
      await client.query("COMMIT")
      return true
    } catch (err) {
      await rollbackQuietly(client)
      throw err
    } finally {
      client.release()
    }
  }

  /** The attempt is over and will not be retried. The reason is shown to whoever asked for it. */
  async failProofJob(id: string, error: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE proof_jobs
          SET state = 'failed', error = $2, finished_at = now(), updated_at = now()
        WHERE id = $1 AND state = 'proving'`,
      [id, error.slice(0, 2000)],
    )
    return (result.rowCount ?? 0) > 0
  }

  /** Back to the queue for another attempt. The count already moved, so this cannot loop forever. */
  async requeueProofJob(id: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE proof_jobs
          SET state = 'queued', started_at = NULL, updated_at = now()
        WHERE id = $1 AND state = 'proving'`,
      [id],
    )
    return (result.rowCount ?? 0) > 0
  }

  /**
   * Jobs a dead process left mid-proof. Nothing survives a restart — the message was held in
   * memory — so they go back to the queue, having already spent an attempt.
   *
   * This assumes one runner. A second replica starting would take a live job off the first, and
   * both would prove the same message; claiming is safe either way, releasing is not.
   */
  async releaseStrandedProofJobs(): Promise<number> {
    const result = await this.pool.query(
      `UPDATE proof_jobs SET state = 'queued', started_at = NULL, updated_at = now()
        WHERE state = 'proving'`,
    )
    return result.rowCount ?? 0
  }

  /**
   * Settle one invoice against a wallet transaction and count the payee.
   *
   * The transition is a conditional UPDATE, so the payee counter is bumped by the call that
   * actually moved the row and by no other: a retried mark, or a second wallet submitting the same
   * payment, must not make a first-time payee look familiar. A different transaction reference
   * against an already-paid row is a conflict, never an overwrite.
   */
  async markPaid(
    tenantId: string,
    gmailMessageId: string,
    txReference: string,
  ): Promise<MarkPaidOutcome> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      const moved = await client.query(
        `UPDATE invoices
            SET payment_state = 'paid', paid_tx_reference = $3, paid_at = now(), updated_at = now()
          WHERE tenant_id = $1 AND gmail_message_id = $2 AND payment_state <> 'paid'
        RETURNING payee_domain`,
        [tenantId, gmailMessageId, txReference],
      )

      if (moved.rows.length === 0) {
        const current = await client.query(
          `SELECT payment_state, paid_tx_reference FROM invoices
            WHERE tenant_id = $1 AND gmail_message_id = $2`,
          [tenantId, gmailMessageId],
        )
        await client.query("COMMIT")
        if (current.rows.length === 0) return { result: "not-found" }
        const ref = current.rows[0].paid_tx_reference as string
        return ref === txReference
          ? { result: "already-paid", txReference: ref }
          : { result: "conflict", txReference: ref }
      }

      const domain = moved.rows[0].payee_domain as string
      const counted = await client.query(
        `INSERT INTO payee_history (tenant_id, payee_domain, paid_count, first_paid_at, last_paid_at)
         VALUES ($1, $2, 1, now(), now())
         ON CONFLICT (tenant_id, payee_domain) DO UPDATE
           SET paid_count = payee_history.paid_count + 1, last_paid_at = now()
         RETURNING paid_count, first_paid_at, last_paid_at`,
        [tenantId, domain],
      )
      await client.query("COMMIT")
      const h = counted.rows[0]
      return {
        result: "paid",
        payee: {
          domain,
          timesPaid: h.paid_count,
          firstPaidAt: h.first_paid_at,
          lastPaidAt: h.last_paid_at,
        },
      }
    } catch (err) {
      await rollbackQuietly(client)
      throw err
    } finally {
      client.release()
    }
  }

  /**
   * One page of the digest, provable first and newest first within that, each row joined to the
   * tenant's standing with its payee. Keyset paging on (rank, received_at, gmail_message_id) — the
   * triple is total, so a page boundary that lands inside a group of same-second messages neither
   * repeats nor drops one.
   */
  async digest(tenantId: string, q: DigestQuery): Promise<DigestPage> {
    const params: unknown[] = [tenantId, q.limit + 1]
    let where = ""
    if (q.states?.length) {
      params.push(q.states)
      where += ` AND i.payment_state = ANY($${params.length}::text[])`
    }
    if (q.cursor) {
      params.push(q.cursor.rank, q.cursor.receivedAt, q.cursor.gmailMessageId)
      const [rank, at, id] = [params.length - 2, params.length - 1, params.length]
      where +=
        ` AND (${PROVABILITY_RANK} > $${rank}::int OR (${PROVABILITY_RANK} = $${rank}::int` +
        ` AND (i.received_at, i.gmail_message_id) < ($${at}::timestamptz, $${id}::text)))`
    }

    const rows = await this.pool.query(
      `SELECT ${INVOICE_COLUMNS}
         FROM invoices i
         LEFT JOIN payee_history h
           ON h.tenant_id = i.tenant_id AND h.payee_domain = i.payee_domain
         ${LATEST_PROOF_JOB}
        WHERE i.tenant_id = $1${where}
        ORDER BY provability_rank, i.received_at DESC, i.gmail_message_id DESC
        LIMIT $2`,
      params,
    )

    const taken = (rows.rows as InvoiceDbRow[]).slice(0, q.limit)
    const page = taken.map(toInvoiceRow)
    const more = rows.rows.length > q.limit
    const last = taken[taken.length - 1]
    return {
      invoices: page,
      nextCursor:
        more && last
          ? {
              rank: last.provability_rank,
              receivedAt: last.received_at,
              gmailMessageId: last.gmail_message_id,
            }
          : null,
    }
  }

  async invoice(tenantId: string, gmailMessageId: string): Promise<InvoiceRow | null> {
    const rows = await this.pool.query(
      `SELECT ${INVOICE_COLUMNS}
         FROM invoices i
         LEFT JOIN payee_history h
           ON h.tenant_id = i.tenant_id AND h.payee_domain = i.payee_domain
         ${LATEST_PROOF_JOB}
        WHERE i.tenant_id = $1 AND i.gmail_message_id = $2`,
      [tenantId, gmailMessageId],
    )
    return rows.rows.length ? toInvoiceRow(rows.rows[0] as InvoiceDbRow) : null
  }

  /**
   * Per-currency sums over the filtered set, kept apart by reading: the parsed total and the proven
   * total are different claims about the same invoices and adding them together would state a
   * number that is true of neither. A row the triage refused stays listed and stays out of the sum:
   * what is owed is counted over what can be proved.
   */
  async totals(
    tenantId: string,
    states?: PaymentState[],
  ): Promise<{ parsed: CurrencyTotal[]; proven: CurrencyTotal[] }> {
    // `amount` and `currency` name COLUMNS, and the only two call sites are the ones below.
    const sum = async (amount: string, currency: string): Promise<CurrencyTotal[]> => {
      const params: unknown[] = [tenantId]
      let where = ""
      if (states?.length) {
        params.push(states)
        where = ` AND payment_state = ANY($${params.length}::text[])`
      }
      const rows = await this.pool.query(
        `SELECT ${currency} AS currency, SUM(${amount})::text AS total, count(*)::int AS count
           FROM invoices
          WHERE tenant_id = $1 AND ${amount} IS NOT NULL${where}
            AND (provability IS NULL OR provability->>'level' <> 'none')
          GROUP BY ${currency}
          ORDER BY ${currency}`,
        params,
      )
      return rows.rows as CurrencyTotal[]
    }
    const [parsed, proven] = await Promise.all([
      sum("parsed_amount", "parsed_currency"),
      sum("proven_amount", "proven_currency"),
    ])
    return { parsed, proven }
  }

  /** Whether this message already has a row. Lets a scan skip re-fetching an 85KB body to no effect. */
  async hasScannedMessage(tenantId: string, gmailMessageId: string): Promise<boolean> {
    const rows = await this.pool.query(
      `SELECT 1 FROM invoices WHERE tenant_id = $1 AND gmail_message_id = $2`,
      [tenantId, gmailMessageId],
    )
    return rows.rows.length > 0
  }

  /**
   * The scan loop's direct write of the cursor and health, as against finishScan/failScan, which
   * are the route's two named transitions. Creates the row if the tenant has never scanned.
   */
  async saveSyncState(
    tenantId: string,
    state: { historyId: string | null; consecutiveFailures: number; lastError: string | null },
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO tenant_sync_state (tenant_id, history_id, consecutive_failures, last_error,
                                      last_scan_started_at, last_scan_ok_at, scan_lease_until)
       VALUES ($1, $2, $3, $4, now(), CASE WHEN $4::text IS NULL THEN now() END, NULL)
       ON CONFLICT (tenant_id) DO UPDATE
         SET history_id = EXCLUDED.history_id,
             consecutive_failures = EXCLUDED.consecutive_failures,
             last_error = EXCLUDED.last_error,
             last_scan_started_at = now(),
             last_scan_ok_at = CASE WHEN EXCLUDED.last_error IS NULL THEN now()
                                    ELSE tenant_sync_state.last_scan_ok_at END,
             scan_lease_until = NULL`,
      [
        tenantId,
        state.historyId,
        state.consecutiveFailures,
        state.lastError?.slice(0, 2000) ?? null,
      ],
    )
  }

  /**
   * Every tenant with a live Gmail connection, provisioned into `tenants` on the way out.
   *
   * Connecting a mailbox is the one act that creates a tenant: `gmail_connections` is written by
   * the consent flow, and without this the scan loop would have credentials for a mailbox that owns
   * no rows.
   */
  async listActiveTenants(): Promise<{ tenantId: string; mailbox: string }[]> {
    const rows = await this.pool.query(
      `WITH live AS (
         SELECT tenant, mailbox FROM gmail_connections
          WHERE refresh_token_enc IS NOT NULL AND revoked_at IS NULL
       ), provisioned AS (
         INSERT INTO tenants (id, mailbox) SELECT tenant, mailbox FROM live
         ON CONFLICT (id) DO NOTHING RETURNING id
       )
       SELECT tenant, mailbox FROM live ORDER BY tenant`,
    )
    // The sync row follows the tenant row; a tenant that has never scanned still needs a cursor.
    await this.pool.query(
      `INSERT INTO tenant_sync_state (tenant_id) SELECT id FROM tenants ON CONFLICT DO NOTHING`,
    )
    return rows.rows.map((r) => ({ tenantId: r.tenant, mailbox: r.mailbox }))
  }

  /** Every payee this tenant has paid, most recent first. */
  async payeeHistory(tenantId: string): Promise<PayeeStanding[]> {
    const rows = await this.pool.query(
      `SELECT payee_domain, paid_count, first_paid_at, last_paid_at
         FROM payee_history WHERE tenant_id = $1 ORDER BY last_paid_at DESC NULLS LAST`,
      [tenantId],
    )
    return rows.rows.map((r) => ({
      domain: r.payee_domain,
      timesPaid: r.paid_count,
      firstPaidAt: r.first_paid_at,
      lastPaidAt: r.last_paid_at,
    }))
  }
}
