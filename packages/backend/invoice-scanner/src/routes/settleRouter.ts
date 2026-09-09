/**
 * The payer's side of the reply.
 *
 *   POST /tenants/:tenantId/claims/:intentId/reply
 *
 * The payee has replied. This takes the reply exactly as delivered, verifies it against the payee
 * domain's own DKIM key, and answers with the L2 address the challenge names.
 *
 * Only the wallet route needs this. A supplier being paid to their bank replies to nothing: the
 * account is already printed on the invoice they sent, under the same signature that proves the
 * total, so `payRouter` prepares that payout at pay time and this endpoint is never reached.
 *
 * Raw bytes in, not a parsed message. A signature is over bytes, and anything that re-encodes a
 * message on the way here destroys the only thing that makes the reply worth reading. The body is
 * therefore `message/rfc822`, capped, and never round-tripped through JSON.
 *
 * This route decides nothing about who is paid. It reports what the payee's signature authorises,
 * and every refusal is a string a human can act on rather than a generic 400.
 */

import { Router, text, type Request } from "express"

import { HttpError, respondHttpError } from "../httpError.js"
import { verifyClaimReply, type ClaimRecord } from "../pay/index.js"
import { pathParam, requireTenant, tenantOf, type TenantGateDeps } from "./gate.js"

const NS = "OBSIDION_INVOICE_AUTH_V1"

export const REPLY_PREIMAGE = (tenantId: string, intentId: string): string =>
  [NS, "REPLY", tenantId, intentId].join(":")

/** A reply with attachments is still a reply; this only keeps an upload from being a denial of service. */
const MAX_REPLY_BYTES = 2 * 1024 * 1024

export interface SettleRouterDeps {
  gate: TenantGateDeps
  /** The link the reply answers. Owned by whatever wrote it at pay time. */
  lookup: { claimRecord(intentId: string): Promise<ClaimRecord | null> }
}

export interface SettleResponse {
  intentId: string
  /** The address the challenge bound the release to. */
  claimer: string
  payeeDomain: string
  signingDomain: string
  /** An account named in the reply, which is a CHANGE of destination and needs a payer's decision. */
  proposedIban?: string
  /** The same, for a reply naming a UK pair. A supplier who prints one prints no IBAN. */
  proposedAccount?: { accountNumber: string; sortCode: string }
}

export function createSettleRouter(deps: SettleRouterDeps): Router {
  const router = Router()

  router.post(
    "/:tenantId/claims/:intentId/reply",
    text({ type: ["message/rfc822", "text/plain"], limit: MAX_REPLY_BYTES }),
    requireTenant(deps.gate, (req: Request) =>
      REPLY_PREIMAGE(pathParam(req, "tenantId"), pathParam(req, "intentId")),
    ),
    async (req, res) => {
      try {
        const tenant = tenantOf(req)
        const intentId = pathParam(req, "intentId")
        const claimer = String(req.query.claimer ?? "").trim()
        if (!/^0x[0-9a-fA-F]{1,64}$/.test(claimer)) {
          throw new HttpError(400, "claimer must be a 0x address")
        }
        const raw = typeof req.body === "string" ? req.body : ""
        if (!raw) throw new HttpError(400, "send the reply as message/rfc822")

        const record = await deps.lookup.claimRecord(intentId)
        if (!record) throw new HttpError(404, "unknown claim")

        const authorization = await verifyClaimReply({
          raw: Buffer.from(raw, "latin1"),
          link: record.link,
          claimer,
        })
        // The refusals are the payee's to fix - a wrong address, an unsigned subject, a stale
        // challenge - so they are reported rather than flattened into "invalid".
        if (typeof authorization === "string") {
          throw new HttpError(422, authorization, { details: { intentId } })
        }

        const body: SettleResponse = {
          intentId,
          claimer: authorization.claimer,
          payeeDomain: record.link.payeeDomain,
          signingDomain: authorization.signingDomain,
          // Surfaced, never acted on here. A destination that differs from the invoice's is the
          // shape invoice fraud takes, so it is a payer's decision and not a route's.
          ...(authorization.payout?.iban ? { proposedIban: authorization.payout.iban.value } : {}),
          ...(authorization.payout?.ukAccount
            ? { proposedAccount: authorization.payout.ukAccount }
            : {}),
        }
        console.info(`[settle] ${tenant.id} ${intentId} -> ${authorization.claimer}`)
        res.json(body)
      } catch (err) {
        respondHttpError(res, err, "settle")
      }
    },
  )

  return router
}
