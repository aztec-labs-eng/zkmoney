/**
 * POST /prove/invoice, GET and DELETE /prove/invoice/:id — the invoice tree, proved here for a
 * caller that would rather not spend minutes of its own machine on it.
 *
 * What comes back is exactly what the extension's proving document produces: the leaf proofs with
 * their claims, the keys, the attachment lanes. The escrow verifies those, and this service is
 * trusted only to be there — it re-verifies the signature (rule 2), proves through the same
 * circuits, and cannot produce a tree over bytes nobody signed.
 */

import { createHash } from "node:crypto"
import { Router } from "express"
import { z } from "zod"

import type { InvoiceProverConfig } from "../config.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { createProveLimiter } from "../gating/rateLimiting.js"
import type { InvoiceJobs } from "../invoice/jobs.js"
import { verifyInvoice } from "../invoice/verify.js"
import type { KeyLookup } from "../witness/oracle.js"
import { decodeMessage } from "./proveRouter.js"
import { validateBody } from "./validation.js"

const invoiceRequest = z.object({
  /** The canonicalised signed body, base64. */
  body: z.string().min(1),
  /** The header block as delivered. */
  headers: z.string().min(1),
  /** `bh=` the caller saw. Checked, never trusted. */
  bodyHash: z.string().nullable().optional(),
})

export type InvoiceRequest = z.infer<typeof invoiceRequest>

export interface InvoiceRouterDeps {
  config: InvoiceProverConfig
  jobs: InvoiceJobs
  /** Circuits not on disk. Non-empty is a 503 before any work starts. */
  missingCircuits: () => string[]
  /** How the signer's key is fetched. Test mode reads a records file; otherwise DNS. */
  lookupKey?: KeyLookup
}

/** The job's identity: the bytes it proves, and nothing about who asked. */
const keyOf = (headerBlock: string, body: Uint8Array): string =>
  createHash("sha256").update(headerBlock, "latin1").update("\0").update(body).digest("hex")

export function createInvoiceRouter(deps: InvoiceRouterDeps): Router {
  const router: Router = Router()

  router.post(
    "/",
    createProveLimiter(deps.config.rateLimit, deps.config.IS_TEST_MODE),
    validateBody(invoiceRequest),
    async (req, res) => {
      try {
        const missing = deps.missingCircuits()
        if (missing.length > 0) {
          throw new HttpError(503, "the invoice circuits are not on this host", {
            details: { reason: "circuit_unavailable", missing: missing.join(",") },
          })
        }
        const request = req.body as InvoiceRequest
        const body = decodeMessage(request.body, deps.config.maxRequestBytes)
        await verifyInvoice(request.headers, body, request.bodyHash ?? null, deps.lookupKey)
        const { job, created } = deps.jobs.submit(
          keyOf(request.headers, body),
          body,
          request.headers,
        )
        res.status(created ? 202 : 200).json(job)
      } catch (err) {
        respondHttpError(res, err, "invoice")
      }
    },
  )

  router.get("/:id", (req, res) => {
    const job = deps.jobs.get(req.params.id)
    if (!job) {
      res.status(404).json({ error: "no such job", reason: "not_found" })
      return
    }
    res.json(job)
  })

  router.delete("/:id", (req, res) => {
    const job = deps.jobs.cancel(req.params.id)
    if (!job) {
      res.status(404).json({ error: "no such job", reason: "not_found" })
      return
    }
    res.json(job)
  })

  return router
}
