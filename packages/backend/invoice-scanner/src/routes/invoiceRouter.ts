/**
 * The digest API. Mounted at /tenants; every route is gated, and the gate resolves which mailbox
 * the caller owns before a handler sees a row.
 *
 *   GET  /tenants/:tenantId/digest                      - the rows the wallet renders, plus totals
 *   POST /tenants/:tenantId/invoices/:messageId/paid    - settle one row against a wallet tx
 *   POST /tenants/:tenantId/invoices/:messageId/prove   - queue a background proof of one invoice
 *   GET  /tenants/:tenantId/proofs/:jobId               - that proof's state
 *   POST /tenants/:tenantId/scan                        - scan the mailbox for new invoices
 *
 * Middleware order: validate -> gate -> handler. Validation runs first because the mark-paid
 * preimage covers the transaction reference in the body, which binds a credential to settling ONE
 * invoice with ONE payment.
 */

import { Router, type Request } from "express"
import { z } from "zod"

import type { MailboxScanner } from "../mailCore.js"
import type { ProofRunner } from "../prove/index.js"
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
