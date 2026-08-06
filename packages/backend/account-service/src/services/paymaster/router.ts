/**
 * Paymaster sub-service routes:
 *   GET  /paymaster/info     - open; reports the sponsor mode + EntryPoint
 *   POST /paymaster/sponsor  - gated; op-allowlisted sponsorship
 *
 * Middleware order: freeze (app-level) -> rate-limit (by IP) -> validate ->
 * credential gate -> allowlist -> handler. The gate's preimage is the
 * router-recomputed request fingerprint over the client-controlled op fields (the
 * sponsor rewrites the gas + paymaster fields, so the final op isn't known yet),
 * binding the assertion to the op the client actually asked to sponsor (plan §4.1).
 *
 * The response is exactly the fields the sponsorship fixed — the client adopts
 * them into its own op, signs, and bundles.
 */

import { Router, type RequestHandler } from "express"
import { z } from "zod"
import { type Hex, encodeAbiParameters, keccak256, parseAbiParameters } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import { validateRequest } from "../../middleware/validation.js"
import { HttpError } from "../../httpError.js"
import { requireCredential, type CredentialGateOptions } from "../../gating/credential.js"
import { onboardingLimiter } from "../../gating/rateLimiting.js"
import { UserOpSchema, toPackedUserOp } from "../userOp.js"
import { opAllowlist, type OpAllowlistConfig } from "../opAllowlist.js"
import type { PaymasterService } from "./paymaster_service.js"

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

/**
 * A stable fingerprint over the client-controlled unsigned op fields — the
 * App-Attest pre-sign preimage basis. Excludes the sponsor-set paymasterAndData +
 * the account signature.
 */
export function sponsorRequestFingerprint(op: PackedUserOperation): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters("address, uint256, bytes, bytes, bytes32, uint256, bytes32"),
      [
        op.sender,
        op.nonce,
        op.initCode,
        op.callData,
        op.accountGasLimits,
        op.preVerificationGas,
        op.gasFees,
      ],
    ),
  )
}

export function createPaymasterRouter(
  service: PaymasterService,
  allowlist: OpAllowlistConfig,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
): Router {
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json(service.getInfo())
  })

  const gate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) =>
      PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(toPackedUserOp(req.body.userOp))),
  })

  router.post(
    "/sponsor",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(SponsorSchema),
    gate,
    async (req, res) => {
      try {
        const userOp = toPackedUserOp(req.body.userOp)
        const allow = opAllowlist(userOp, allowlist)
        if (!allow.ok) throw new HttpError(400, `op not allowlisted: ${allow.reason}`)

        const s = await service.sponsor(userOp)
        res.json({
          accountGasLimits: s.accountGasLimits,
          preVerificationGas: s.preVerificationGas.toString(),
          gasFees: s.gasFees,
          paymasterAndData: s.paymasterAndData,
          validUntil: s.validUntil.toString(),
          validAfter: s.validAfter.toString(),
        })
      } catch (err) {
        if (err instanceof HttpError) {
          // Sponsorship is security-sensitive: surface every refusal with its
          // status + reason, not just 5xx.
          console.warn("[paymaster/sponsor] refused:", err.status, err.message)
          res.status(err.status).json({ error: err.message })
        } else {
          console.error("[paymaster/sponsor] error:", err)
          res.status(500).json({ error: "internal error" })
        }
      }
    },
  )

  return router
}
