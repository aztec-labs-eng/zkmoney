/**
 * Paymaster sub-service routes:
 *   GET  /paymaster/info     - open; reports the paymaster address + chainId
 *   POST /paymaster/sponsor  - gated; Tier-A allowlist + ledgered sponsorship sig
 *
 * Middleware order: freeze (app-level) -> rate-limit (by IP) -> validate ->
 * App-Attest gate -> handler. The gate's preimage is the router-recomputed
 * pre-sign request fingerprint (the final userOpHash doesn't exist until the
 * server builds paymasterAndData), so the assertion binds the op the client
 * actually asked to sponsor (plan §4.1).
 */

import { Router, type RequestHandler } from "express"
import { z } from "zod"

import { validateRequest } from "../../middleware/validation.js"
import { respondHttpError } from "../../httpError.js"
import { requireGasUnderCeiling, type GasGate } from "../../gasGate.js"
import { requireCredential, type CredentialGateOptions } from "../../gating/credential.js"
import { onboardingLimiter } from "../../gating/rateLimiting.js"
import { UserOpSchema, serializeUserOp, toPackedUserOp } from "../userOp.js"
import { PaymasterService, sponsorRequestFingerprint } from "./paymaster_service.js"

const SponsorSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id"),
  userOp: UserOpSchema,
})

export const PAYMASTER_SPONSOR_PREIMAGE = (fingerprint: string) =>
  `OBSIDION_ACCT_AUTH_V1:SPONSOR:${fingerprint.toLowerCase()}`

export function createPaymasterRouter(
  service: PaymasterService,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  gasGate: GasGate | null = null,
): Router {
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json({ service: "paymaster", paymaster: service.paymaster })
  })

  const gate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(toPackedUserOp(req.body.userOp))),
  })

  router.post(
    "/sponsor",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(SponsorSchema),
    gate,
    // The grant this mints is the spend commitment itself.
    requireGasUnderCeiling(gasGate, "paymaster/sponsor"),
    async (req, res) => {
      try {
        const out = await service.sponsor({ keyId: req.body.keyId, userOp: toPackedUserOp(req.body.userOp) })
        res.json({
          userOp: serializeUserOp(out.userOp),
          userOpHash: out.userOpHash,
          validUntil: out.validUntil,
          validAfter: out.validAfter,
        })
      } catch (err) {
        // Sponsorship is security-sensitive: surface every refusal (allowlist, ledger
        // conflict, quota, fee floor) with its status + reason + details, not just 5xx.
        respondHttpError(res, err, "paymaster/sponsor")
      }
    },
  )

  return router
}
