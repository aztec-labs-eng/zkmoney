/**
 * The payer's wallet side of an invoice escrow. Three routes, mounted at the service root:
 *
 *   GET  /handoff/:handoffId         - the terms, both proofs and the deposit instruction
 *   GET  /handoff/:handoffId/status  - whether the transaction has been reported, and nothing else
 *   POST /handoff/:handoffId/sent    - the wallet reporting what it sent
 *
 * Ungated on purpose, and for a stronger reason than the claim page: the tenant credential belongs
 * to the business that owes the money, and the payer's WALLET holds none. The handoff token is the
 * whole credential, and what it buys is a description of a payment the page already proved. The
 * money still moves only when the wallet signs, which this service cannot do for anyone.
 *
 * The token rides a header rather than the path or a query, so it reaches no access log and no
 * proxy, and a link that never existed answers exactly as a link presented with the wrong token
 * does — otherwise the 404 would enumerate live handoffs.
 *
 * The big one is a GET with no body: the two proofs run to hundreds of kilobytes, which is why the
 * link carries a reference and this serves the proofs back at all. `status` is the cheap poll and
 * deliberately carries none of them.
 */

import { Router, type Request } from "express"

import { handoffTokenMatches, type HandoffRecord, type HandoffStore } from "../pay/handoff.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { pathParam } from "./gate.js"

/** The handoff token travels here, never in a path, a query or a body. */
export const HANDOFF_TOKEN_HEADER = "x-obsidion-handoff-token"

export const HANDOFF_BASE_PATH = "/handoff"

/** The id is 32 base64url characters; the bound only keeps a silly path out of a lookup. */
const MAX_HANDOFF_ID = 128

/** A 0x hash or address, bounded at a field. */
const HEX = /^0x[0-9a-fA-F]{1,64}$/

export interface HandoffRouterDeps {
  store: HandoffStore
}

export function createHandoffRouter(deps: HandoffRouterDeps): Router {
  const router = Router()

  router.get(`${HANDOFF_BASE_PATH}/:handoffId`, (req, res) => {
    try {
      noTrace(res)
      const record = authorised(req)
      res.json({
        intentId: record.intentId,
        transferId: record.transferId,
        terms: record.terms,
        invoice: record.invoice,
        payout: record.payout,
        deposit: record.deposit,
        show: record.show,
        sent: record.sent,
      })
    } catch (err) {
      respondHttpError(res, err, "handoff")
    }
  })

  router.get(`${HANDOFF_BASE_PATH}/:handoffId/status`, (req, res) => {
    try {
      noTrace(res)
      res.json({ sent: authorised(req).sent })
    } catch (err) {
      respondHttpError(res, err, "handoff")
    }
  })

  router.post(`${HANDOFF_BASE_PATH}/:handoffId/sent`, (req, res) => {
    try {
      noTrace(res)
      const record = authorised(req)
      const body = (req.body ?? {}) as { txHash?: unknown; escrowAddress?: unknown }
      const txHash = String(body.txHash ?? "").trim()
      const escrowAddress = String(body.escrowAddress ?? "").trim()
      if (!HEX.test(txHash)) throw new HttpError(400, "txHash must be a 0x hash")
      if (!HEX.test(escrowAddress)) throw new HttpError(400, "escrowAddress must be a 0x address")

      // Reporting the same transaction twice is a retry. Reporting a different one means two
      // transactions exist for one escrow, and only the payer can say which.
      if (record.sent && record.sent.txHash !== txHash) {
        throw new HttpError(409, "this handoff already names another transaction", {
          details: { txHash: record.sent.txHash, escrowAddress: record.sent.escrowAddress },
        })
      }
      deps.store.markSent(record.handoffId, { txHash, escrowAddress })
      console.info(`[handoff] ${record.transferId} sent in ${txHash} from ${escrowAddress}`)
      res.json({ ok: true })
    } catch (err) {
      respondHttpError(res, err, "handoff")
    }
  })

  /** One answer for a handoff that never existed and one presented with the wrong token. */
  function authorised(req: Request): HandoffRecord {
    const handoffId = pathParam(req, "handoffId")
    const presented = req.header(HANDOFF_TOKEN_HEADER)
    if (!presented) throw new HttpError(401, "missing handoff token")
    if (handoffId.length > MAX_HANDOFF_ID) throw new HttpError(404, "unknown handoff")

    const record = deps.store.get(handoffId)
    if (!record || !handoffTokenMatches(presented, record.token)) {
      throw new HttpError(404, "unknown handoff")
    }
    return record
  }

  return router
}

/** The token is in a header on a page the payer opened: no Referer, and nothing cached anywhere. */
function noTrace(res: Parameters<typeof respondHttpError>[0]): void {
  res.setHeader("Referrer-Policy", "no-referrer")
  res.setHeader("Cache-Control", "no-store")
}
