/**
 * The digest API. Mounted at /tenants; every route is gated, and the gate resolves which mailbox
 * the caller owns before a handler sees a row.
 *
 *   GET  /tenants/:tenantId/digest                      - the rows the wallet renders, plus totals
 *   POST /tenants/:tenantId/invoices/:messageId/paid    - settle one row against a wallet tx
 *   POST /tenants/:tenantId/invoices/:messageId/prove   - queue a background proof of one invoice
 *   GET  /tenants/:tenantId/proofs/:jobId               - that proof's state
 *   POST /tenants/:tenantId/scan                        - scan the mailbox for new invoices
 *   POST /tenants/:tenantId/invoices                    - file one message the caller already holds
 *
 * Middleware order: validate -> gate -> handler. Validation runs first because the mark-paid
 * preimage covers the transaction reference in the body, which binds a credential to settling ONE
 * invoice with ONE payment.
 */

import { Router, type Request } from "express"
import { z } from "zod"

import type { MailboxScanner } from "../mailCore.js"
import type { ProofRunner } from "../prove/index.js"
import { readMessage } from "../scan/scanner.js"
import type { MailCoreOps } from "../scan/index.js"
import { PAYMENT_STATES, type PaymentState, type PgInvoiceStore } from "../store/PgInvoiceStore.js"
import { decodeCursor, encodeCursor, invoiceView, proofJobView, syncView } from "./digestView.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { pathParam, requireTenant, tenantOf, type TenantGateDeps } from "./gate.js"
import { validateRequest } from "./validation.js"

const NS = "OBSIDION_INVOICE_AUTH_V1"

export const DIGEST_PREIMAGE = (tenantId: string) => `${NS}:DIGEST:${tenantId}`
export const SCAN_PREIMAGE = (tenantId: string) => `${NS}:SCAN:${tenantId}`
export const MARK_PAID_PREIMAGE = (tenantId: string, messageId: string, txReference: string) =>
  `${NS}:MARK_PAID:${tenantId}:${messageId}:${txReference}`
/** Binds the credential to proving ONE invoice, the way marking paid binds to one settlement. */
export const PROVE_PREIMAGE = (tenantId: string, messageId: string) =>
  `${NS}:PROVE:${tenantId}:${messageId}`
export const PROOF_JOB_PREIMAGE = (tenantId: string, jobId: string) =>
  `${NS}:PROOF_JOB:${tenantId}:${jobId}`
export const INGEST_PREIMAGE = (tenantId: string, messageId: string) =>
  `${NS}:INGEST:${tenantId}:${messageId}`

const DEFAULT_PAGE = 50
const MAX_PAGE = 200
/** Bounds a scan that dies mid-run: the lease lapses and the next trigger takes over. */
const SCAN_LEASE_SECONDS = 900

const DigestQuerySchema = z.object({
  state: z
    .string()
    .optional()
    .transform((s) =>
      s
        ? s
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean)
        : undefined,
    )
    .refine((list) => !list || list.every((s) => PAYMENT_STATES.includes(s as PaymentState)), {
      message: `state must be a comma-separated subset of ${PAYMENT_STATES.join(", ")}`,
    }),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).optional(),
  cursor: z.string().min(1).max(512).optional(),
})

const MarkPaidSchema = z.object({
  /** The wallet transaction that settled it. Opaque here; the wallet owns its shape. */
  txReference: z.string().min(1).max(256),
})

const IngestSchema = z.object({
  /** Gmail's id, so the row is the one the reader's card and the digest both name. */
  messageId: z.string().min(1).max(64),
  threadId: z.string().min(1).max(64).optional(),
  /** The RFC 822 bytes, base64 in either alphabet. */
  raw: z.string().min(1),
  /** Gmail's receipt time, epoch ms. Absent means the Date header, then now. */
  receivedAt: z.string().regex(/^\d+$/).optional(),
  /**
   * What the page read out of an attachment. A PDF invoice prints its total on the document and
   * its text parts name none, so the service's own classifier finds nothing; this is filed instead.
   */
  extraction: z
    .object({
      amount: z.object({
        value: z.string().regex(/^\d+(\.\d{1,4})?$/),
        currency: z.string().length(3),
      }),
      reference: z.string().min(1).max(64).optional(),
      iban: z.string().min(15).max(42).optional(),
      ukAccount: z
        .object({
          accountNumber: z.string().regex(/^\d{8}$/),
          sortCode: z.string().regex(/^\d{2}-\d{2}-\d{2}$/),
        })
        .optional(),
      accountName: z.string().min(1).max(140).optional(),
      accountOwnerType: z.enum(["business", "individual"]).optional(),
      bankName: z.string().min(1).max(60).optional(),
      bic: z
        .string()
        .regex(/^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/)
        .optional(),
      address: z
        .object({
          streetLine1: z.string().min(1).max(35),
          streetLine2: z.string().min(1).max(35).optional(),
          city: z.string().min(1).max(35),
          state: z.string().min(1).max(35).optional(),
          postalCode: z.string().min(1).max(16).optional(),
          country: z.string().length(3).optional(),
        })
        .optional(),
    })
    .optional(),
})

/** Step the `after:` bound back N months, leaving every other clause alone. */
export function widenQuery(query: string, months: number): string {
  const m = query.match(/after:(\d{4})\/(\d{2})\/(\d{2})/)
  if (!m) return query
  const from = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  from.setMonth(from.getMonth() - months)
  const pad = (n: number) => String(n).padStart(2, "0")
  const at = `${from.getFullYear()}/${pad(from.getMonth() + 1)}/${pad(from.getDate())}`
  return query.replace(/after:\d{4}\/\d{2}\/\d{2}/, `after:${at}`)
}

export interface InvoiceRouterDeps {
  store: PgInvoiceStore
  /** The configured search, so a widened one-off can be derived from it. */
  query: string
  gate: TenantGateDeps
  /** Absent until the scanner lane is wired; /scan then answers 503 rather than pretending. */
  scanner?: MailboxScanner
  /** Absent until a prover is reachable; /prove then answers 503 rather than queueing forever. */
  prover?: ProofRunner
  /** Reads a posted message the way the scanner reads a mailbox. Absent means /invoices answers 503. */
  mail?: MailCoreOps
}

export function createInvoiceRouter(deps: InvoiceRouterDeps): Router {
  const router = Router()
  const { store } = deps

  router.get(
    "/:tenantId/digest",
    validateRequest(DigestQuerySchema, "query"),
    requireTenant(deps.gate, (req) => DIGEST_PREIMAGE(pathParam(req, "tenantId"))),
    async (req, res) => {
      try {
        const q = res.locals.query as z.infer<typeof DigestQuerySchema>
        const tenant = tenantOf(req)
        const states = q.state as PaymentState[] | undefined
        const cursor = q.cursor ? decodeCursor(q.cursor) : null
        if (q.cursor && !cursor) throw new HttpError(400, "malformed cursor")

        const limit = q.limit ?? DEFAULT_PAGE
        const [page, totals, sync] = await Promise.all([
          store.digest(tenant.id, { states, limit, cursor: cursor ?? undefined }),
          store.totals(tenant.id, states),
          store.syncState(tenant.id),
        ])

        res.json({
          tenant: tenant.id,
          mailbox: tenant.mailbox,
          generatedAt: new Date().toISOString(),
          sync: syncView(sync),
          filter: { states: states ?? null },
          returned: page.invoices.length,
          // Split by reading and by currency. Adding the parsed and proven columns together would
          // state a total that is true of neither.
          totals,
          invoices: page.invoices.map(invoiceView),
          nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
        })
      } catch (err) {
        respondHttpError(res, err, "digest")
      }
    },
  )

  router.post(
    "/:tenantId/invoices/:messageId/paid",
    validateRequest(MarkPaidSchema),
    requireTenant(deps.gate, (req: Request) =>
      MARK_PAID_PREIMAGE(
        pathParam(req, "tenantId"),
        pathParam(req, "messageId"),
        req.body.txReference,
      ),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        const outcome = await store.markPaid(
          tenant.id,
          pathParam(req, "messageId"),
          req.body.txReference,
        )
        switch (outcome.result) {
          case "not-found":
            throw new HttpError(404, "unknown invoice")
          case "conflict":
            // Already settled by a different transaction. Overwriting would erase which payment
            // actually paid it, so the caller has to reconcile.
            throw new HttpError(409, "invoice already settled by another transaction", {
              details: { txReference: outcome.txReference },
            })
          case "already-paid":
            res.json({ state: "paid", txReference: outcome.txReference, changed: false })
            return
          case "paid": {
            const row = await store.invoice(tenant.id, pathParam(req, "messageId"))
            res.json({
              state: "paid",
              txReference: req.body.txReference,
              changed: true,
              payee: outcome.payee,
              invoice: row ? invoiceView(row) : null,
            })
            return
          }
        }
      } catch (err) {
        respondHttpError(res, err, "markPaid")
      }
    },
  )

  /**
   * Queue a proof of one invoice and answer immediately.
   *
   * Nothing waits on a proof: the circuit is nine million gates and a real body is worse, so this
   * returns the job and the digest polls it. A second click joins the running job rather than
   * buying the same proof twice.
   */
  router.post(
    "/:tenantId/invoices/:messageId/prove",
    requireTenant(deps.gate, (req) =>
      PROVE_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "messageId")),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        if (!deps.prover) throw new HttpError(503, "no prover configured")

        const outcome = await deps.prover.enqueue(tenant.id, pathParam(req, "messageId"))
        if (outcome.result === "unknown-invoice") throw new HttpError(404, "unknown invoice")
        res
          .status(202)
          .json({ queued: outcome.result === "queued", job: proofJobView(outcome.job) })
      } catch (err) {
        respondHttpError(res, err, "prove")
      }
    },
  )

  /** One job's state. The digest polls this until it settles. */
  router.get(
    "/:tenantId/proofs/:jobId",
    requireTenant(deps.gate, (req) =>
      PROOF_JOB_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "jobId")),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        if (!deps.prover) throw new HttpError(503, "no prover configured")

        const job = await deps.prover.job(tenant.id, pathParam(req, "jobId"))
        if (!job) throw new HttpError(404, "unknown proof job")
        res.json({ job: proofJobView(job) })
      } catch (err) {
        respondHttpError(res, err, "proofJob")
      }
    },
  )

  /**
   * Runs the scan and answers with what it found. The lease taken in `beginScan` is what makes a
   * duplicate trigger safe: the second caller is refused, not queued behind a scan that would find
   * the same messages.
   */
  router.post(
    "/:tenantId/invoices",
    validateRequest(IngestSchema),
    requireTenant(deps.gate, (req) =>
      INGEST_PREIMAGE(pathParam(req, "tenantId"), String(req.body.messageId)),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        if (!deps.mail) throw new HttpError(503, "no mail reader configured")
        const body = req.body as z.infer<typeof IngestSchema>

        const raw = decodeBase64(body.raw)
        if (!raw) throw new HttpError(400, "raw is not base64")

        let read
        try {
          read = await readMessage(
            deps.mail,
            {
              id: body.messageId,
              threadId: body.threadId ?? null,
              ...(body.receivedAt ? { internalDate: body.receivedAt } : {}),
              labelIds: [],
              raw,
            },
            Date.now(),
            body.extraction,
          )
        } catch (err) {
          // mail-core refusing the bytes is a property of the message, so 422 and not 502.
          throw new HttpError(422, err instanceof Error ? err.message : "unreadable message")
        }
        if (!read.invoice) {
          throw new HttpError(422, "message is not an invoice", {
            details: { dkim: read.dkim.status },
          })
        }

        const { inserted } = await store.upsertScanned(tenant.id, read.invoice)
        const row = await store.invoice(tenant.id, body.messageId)
        if (!row) throw new HttpError(500, "filed row did not read back")
        res.status(inserted ? 201 : 200).json({ inserted, invoice: invoiceView(row) })
      } catch (err) {
        respondHttpError(res, err, "ingest")
      }
    },
  )

  router.post(
    "/:tenantId/scan",
    requireTenant(deps.gate, (req) => SCAN_PREIMAGE(pathParam(req, "tenantId"))),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        if (!deps.scanner) throw new HttpError(503, "no mailbox scanner configured")

        const start = await store.beginScan(tenant.id, SCAN_LEASE_SECONDS)
        if (start.result === "unknown-tenant") throw new HttpError(404, "unknown tenant")
        if (start.result === "busy") {
          throw new HttpError(409, "a scan is already running", {
            retryAfterSec: Math.max(1, Math.ceil((start.leaseUntil.getTime() - Date.now()) / 1000)),
          })
        }

        // The lease is held from here, so every exit below releases it.
        try {
          // ?months=N widens the configured window that far further back, for a mailbox whose
          // recent history is thin. A widened search cannot use the history cursor, since Gmail's
          // history API takes no query.
          const months = Math.min(Number(req.query.months) || 0, 60)
          const widened = months > 0 ? widenQuery(deps.query, months) : undefined
          const found = await deps.scanner.scan({
            tenantId: tenant.id,
            mailbox: start.mailbox,
            sinceHistoryId: widened ? null : start.sinceHistoryId,
            queryOverride: widened,
          })
          let added = 0
          for (const invoice of found.invoices) {
            const { inserted } = await store.upsertScanned(tenant.id, invoice)
            if (inserted) added++
          }
          await store.finishScan(tenant.id, found.historyId)
          res.json({ scanned: found.invoices.length, new: added, historyId: found.historyId })
        } catch (err) {
          // The cursor stays where it was, so the next run re-covers the window this one dropped.
          await store.failScan(tenant.id, err instanceof Error ? err.message : String(err))
          throw new HttpError(502, "mailbox scan failed")
        }
      } catch (err) {
        respondHttpError(res, err, "scan")
      }
    },
  )

  return router
}

/** Strict in either alphabet. Node skips bytes it does not recognise, which would file a different message. */
function decodeBase64(encoded: string): Uint8Array | null {
  const compact = encoded.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/")
  const padded = compact.padEnd(compact.length + ((4 - (compact.length % 4)) % 4), "=")
  const bytes = Buffer.from(padded, "base64")
  return bytes.length > 0 && bytes.toString("base64") === padded ? new Uint8Array(bytes) : null
}
