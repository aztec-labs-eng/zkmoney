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
import type { Hex } from "viem"
import type { PackedUserOperation } from "@oxide/l1-contracts"

import { validateRequest } from "../../middleware/validation.js"
import { HttpError } from "../../httpError.js"
import { requireAppAttest, type AppAttestGateOptions } from "../../gating/appAttest.js"
import { onboardingLimiter } from "../../gating/rateLimiting.js"
import { PaymasterService, sponsorRequestFingerprint } from "./paymaster_service.js"

const HEX = /^0x[0-9a-fA-F]*$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const BYTES32 = /^0x[0-9a-fA-F]{64}$/
const UINT = /^\d+$/

const UserOpSchema = z.object({
  sender: z.string().regex(ADDRESS, "sender must be a 0x 20-byte address"),
  nonce: z.string().regex(UINT, "nonce must be a decimal string"),
  initCode: z.string().regex(HEX, "initCode must be hex"),
  callData: z.string().regex(HEX, "callData must be hex"),
  accountGasLimits: z.string().regex(BYTES32, "accountGasLimits must be 0x 32-byte hex"),
  preVerificationGas: z.string().regex(UINT, "preVerificationGas must be a decimal string"),
  gasFees: z.string().regex(BYTES32, "gasFees must be 0x 32-byte hex"),
  paymasterAndData: z.string().regex(HEX, "paymasterAndData must be hex"),
  signature: z.string().regex(HEX, "signature must be hex"),
})

const SponsorSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id"),
  userOp: UserOpSchema,
})

type UserOpBody = z.infer<typeof UserOpSchema>

export const PAYMASTER_SPONSOR_PREIMAGE = (fingerprint: string) =>
  `OBSIDION_ACCT_AUTH_V1:SPONSOR:${fingerprint.toLowerCase()}`

function toPackedUserOp(u: UserOpBody): PackedUserOperation {
  return {
    sender: u.sender as Hex,
    nonce: BigInt(u.nonce),
    initCode: u.initCode as Hex,
    callData: u.callData as Hex,
    accountGasLimits: u.accountGasLimits as Hex,
    preVerificationGas: BigInt(u.preVerificationGas),
    gasFees: u.gasFees as Hex,
    paymasterAndData: u.paymasterAndData as Hex,
    signature: u.signature as Hex,
  }
}

/** Serialize a UserOp back over JSON (bigint nonce/preVerificationGas -> strings). */
export function serializeUserOp(op: PackedUserOperation): Record<string, string> {
  return {
    sender: op.sender,
    nonce: op.nonce.toString(),
    initCode: op.initCode,
    callData: op.callData,
    accountGasLimits: op.accountGasLimits,
    preVerificationGas: op.preVerificationGas.toString(),
    gasFees: op.gasFees,
    paymasterAndData: op.paymasterAndData,
    signature: op.signature,
  }
}

export function createPaymasterRouter(
  service: PaymasterService,
  gateDeps: Omit<AppAttestGateOptions, "preimage">,
): Router {
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json({ service: "paymaster", paymaster: service.paymaster })
  })

  const gate: RequestHandler = requireAppAttest({
    ...gateDeps,
    preimage: (req) => PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(toPackedUserOp(req.body.userOp))),
  })

  router.post(
    "/sponsor",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(SponsorSchema),
    gate,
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
        if (err instanceof HttpError) {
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
