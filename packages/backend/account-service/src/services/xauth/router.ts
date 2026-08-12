/**
 * X sign-in routes — the browser's route to a gated credential:
 *   GET  /xauth/info     - open; reports whether X sign-in is available + the redirect it expects
 *   POST /xauth/start    - open; returns the authorize URL to send the user to
 *   POST /xauth/session  - open; redeems the code and binds the client's P-256 key
 *
 * These are NOT credential-gated, which is the point: they are how a browser acquires a credential
 * in the first place, exactly as `/attest/key` is for a device. Both are bounded by the IP limiter
 * and are one-shot in their own right — `/xauth/session` consumes the PKCE state as it reads it,
 * and possession of a live X authorization code is itself the proof.
 */

import { Router } from "express"
import { z } from "zod"

import { respondHttpError } from "../../httpError.js"
import { validateRequest } from "../../middleware/validation.js"
import type { AccountServiceLimiters } from "../../gating/rateLimiting.js"
import type { XAuthService } from "./x_auth_service.js"

const JwkSchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().min(1).max(128),
  y: z.string().min(1).max(128),
})

const SessionSchema = z.object({
  code: z.string().min(1).max(512),
  state: z.string().min(1).max(256),
  publicKey: JwkSchema,
})

export function createXAuthRouter(
  service: XAuthService,
  testMode: boolean,
  limiters: Pick<AccountServiceLimiters, "openXAuthStart" | "openXAuthSession">,
): Router {
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json({ service: "xauth", available: true, redirectUri: service.redirectUri })
  })

  router.post("/start", limiters.openXAuthStart, async (_req, res) => {
    try {
      res.json(await service.start())
    } catch (err) {
      respondHttpError(res, err, "xauth/start")
    }
  })

  router.post(
    "/session",
    limiters.openXAuthSession,
    validateRequest(SessionSchema),
    async (req, res) => {
      try {
        const { code, state, publicKey } = req.body as z.infer<typeof SessionSchema>
        res.json(await service.createSession({ code, state, publicKey }))
      } catch (err) {
        respondHttpError(res, err, "xauth/session")
      }
    },
  )

  return router
}
