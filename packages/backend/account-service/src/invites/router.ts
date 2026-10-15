import { createHash } from "crypto"
import { Router, type Request, type RequestHandler } from "express"
import { recoverAddress, type Hex } from "viem"
import { z } from "zod"

import {
  requireCredential,
  type CredentialContext,
  type CredentialGateOptions,
} from "../gating/credential.js"
import type { AccountServiceLimiters } from "../gating/rateLimiting.js"
import { HttpError, respondHttpError } from "../httpError.js"
import { validateRequest } from "../middleware/validation.js"
import { RESERVATION_FRESHNESS_SECONDS } from "../services/domain/router.js"
import { INVITE_CODE, type PgInviteStore } from "./PgInviteStore.js"

/** TRANSFER is the moving subject's signature, ACCEPT the new subject's counter-signature. */
type InviteRoute = "CODE" | "ATTRIBUTE" | "STATUS" | "TRANSFER" | "ACCEPT"

export const INVITE_PREIMAGE = (
  route: InviteRoute,
  subject: string,
  timestamp: number,
  code = "",
) => `OBSIDION_ACCT_AUTH_V1:INVITE_${route}:${subject.toLowerCase()}:${timestamp}:${code}`

const Subject = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/, "keyId must be the lowercased bootstrap address")
const Signed = z.object({ keyId: Subject, timestamp: z.coerce.number().int() })
const Attribute = Signed.extend({ code: z.string().regex(INVITE_CODE) })
const Transfer = Signed.extend({
  newKeyId: Subject,
  newSignature: z
    .string()
    .regex(/^0x[0-9a-fA-F]{130}$/, "newSignature must be a 65-byte signature"),
})

type Fields = { keyId: string; timestamp: number; code?: string; newKeyId?: string }

export function createInviteRouter(
  store: PgInviteStore,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiters: Pick<AccountServiceLimiters, "inviteCode" | "inviteAttribute" | "inviteStatus">,
  inviteeRegistered: (subject: string) => Promise<boolean>,
  frozen = false,
): Router {
  const router = Router()

  // The service-wide freeze gate lets GETs through; this one writes a row on its first call.
  const unlessFrozen: RequestHandler = (_req, res, next) => {
    if (frozen) res.status(503).json({ error: "service frozen" })
    else next()
  }

  const signed = (route: InviteRoute, source: "query" | "body", schema: z.ZodTypeAny) => {
    const fields = (req: Request) => req[source] as Fields
    const fresh: RequestHandler = (req, res, next) => {
      const skew = Math.abs(Math.floor(Date.now() / 1000) - fields(req).timestamp)
      if (skew > RESERVATION_FRESHNESS_SECONDS) res.status(401).json({ error: "stale credential" })
      else next()
    }
    return [
      validateRequest(schema, source),
      fresh,
      requireCredential({
        ...gateDeps,
        subjectFrom: (req) => fields(req).keyId,
        preimage: (req) => {
          const { keyId, timestamp, code, newKeyId } = fields(req)
          return INVITE_PREIMAGE(route, keyId, timestamp, code ?? newKeyId)
        },
      }),
    ]
  }

  const handle =
    (label: string, run: (subject: string, req: Request) => Promise<object>): RequestHandler =>
    async (req, res) => {
      try {
        const ctx = req as Request & CredentialContext
        if (!ctx.credentialSubject && !gateDeps.testMode) {
          throw new Error("gated request reached the handler with no verified credential")
        }
        const subject = ctx.credentialSubject ?? (req.query.keyId || req.body.keyId)
        res.json(await run(String(subject).toLowerCase(), req))
      } catch (err) {
        respondHttpError(res, err, label)
      }
    }

  const notMoved = async (subject: string) => {
    if (await store.movedTo(subject)) throw new HttpError(409, "subject_moved")
  }

  router.get(
    "/invite",
    unlessFrozen,
    limiters.inviteCode,
    ...signed("CODE", "query", Signed),
    handle("domain/invite", async (subject) => {
      await notMoved(subject)
      return { code: await store.codeFor(subject) }
    }),
  )
  router.post(
    "/invite/attribute",
    limiters.inviteAttribute,
    ...signed("ATTRIBUTE", "body", Attribute),
    handle("domain/invite/attribute", async (subject, req) => {
      if (await inviteeRegistered(subject)) throw new HttpError(409, "invitee_registered")
      return { attributed: await store.attribute(subject, req.body.code) }
    }),
  )
  router.get(
    "/invite/status",
    limiters.inviteStatus,
    ...signed("STATUS", "query", Signed),
    handle("domain/invite/status", (subject) => store.statusFor(subject)),
  )

  // One request carries both signatures over the same (old, new, timestamp): the move is one-shot,
  // so a replay inside the freshness window only answers "repeat".
  router.post(
    "/invite/transfer",
    unlessFrozen,
    limiters.inviteCode,
    ...signed("TRANSFER", "body", Transfer),
    handle("domain/invite/transfer", async (subject, req) => {
      const { newKeyId, newSignature, timestamp } = req.body as z.infer<typeof Transfer>
      const hash = createHash("sha256")
        .update(INVITE_PREIMAGE("ACCEPT", newKeyId, timestamp, subject))
        .digest("hex")
      const signer = await recoverAddress({
        hash: `0x${hash}`,
        signature: newSignature as Hex,
      }).catch(() => undefined)
      if (signer?.toLowerCase() !== newKeyId) throw new HttpError(401, "counter_signature_mismatch")
      return { status: await store.transfer(subject, newKeyId) }
    }),
  )

  return router
}
