/**
 *   POST /domain/eligibility/claim - gated; burns a past zk.money user's eligibility nullifier for the
 *                                    subject's entitlement. The proof's public `owner` must be the subject.
 */
import { Router, type Request, type RequestHandler } from "express"
import { z } from "zod"
import type { Hex } from "viem"
import { BN254_FR_MODULUS, ELIGIBILITY_VK_BASE64 } from "@obsidion/core/constants"

import { validateRequest } from "../middleware/validation.js"
import { HttpError, respondHttpError } from "../httpError.js"
import {
  requireCredential,
  type CredentialContext,
  type CredentialGateOptions,
} from "../gating/credential.js"
import { verifyUltraHonkProof } from "../goldenTicket/verifier.js"
import type { PgEligibilityClaimStore } from "./PgEligibilityClaimStore.js"

/** The circuit's category for a past zk.money user; only it earns the zkmoney camp. */
export const PAST_USER_CATEGORY = 1

export const PAST_USER_PREIMAGE = (nullifier: string, owner: string) =>
  `OBSIDION_ACCT_AUTH_V1:PAST_USER:${nullifier.toLowerCase()}:${owner.toLowerCase()}`

const FIELD = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "public inputs must be 0x 32-byte hex fields")
  .refine((v) => BigInt(v) < BN254_FR_MODULUS, "public inputs must be canonical field elements")

const PastUserSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be the credential's declared subject"),
  proof: z.string().regex(/^0x(?:[0-9a-fA-F]{2}){1,65536}$/, "proof must be 0x hex bytes"),
  /** The circuit's public inputs in ABI order: merkle_root, category, owner, then the nullifier. */
  publicInputs: z.tuple([FIELD, FIELD, FIELD, FIELD]),
})

export interface PastUserDeps {
  root: Hex
  store: PgEligibilityClaimStore
}

export function createPastUserRouter(
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiter: RequestHandler,
  { root, store }: PastUserDeps,
): Router {
  const router = Router()
  router.post(
    "/eligibility/claim",
    limiter,
    validateRequest(PastUserSchema),
    requireCredential({
      ...gateDeps,
      preimage: (req) => PAST_USER_PREIMAGE(req.body.publicInputs[3], req.body.publicInputs[2]),
    }),
    async (req, res) => {
      try {
        const ctx = req as Request & CredentialContext
        if (!ctx.credentialKind && !gateDeps.testMode) {
          throw new Error("gated request reached the handler with no verified credential kind")
        }
        const subject = String(ctx.credentialSubject ?? req.body.keyId).toLowerCase()
        const [merkleRoot, category, owner, nullifier] = req.body.publicInputs as Hex[]
        if (owner.toLowerCase() !== `0x${subject.slice(2).padStart(64, "0")}`) {
          throw new HttpError(403, "past_user_owner_mismatch")
        }
        if (BigInt(merkleRoot) !== BigInt(root)) throw new HttpError(400, "past_user_root_mismatch")
        if (BigInt(category) !== BigInt(PAST_USER_CATEGORY)) {
          throw new HttpError(400, "past_user_category")
        }
        const publicInputs = req.body.publicInputs as Hex[]
        if (!(await verifyUltraHonkProof(ELIGIBILITY_VK_BASE64, req.body.proof, publicInputs))) {
          throw new HttpError(400, "past_user_invalid")
        }
        const status = await store.claim({
          category: PAST_USER_CATEGORY,
          nullifier: BigInt(nullifier),
          subject,
          merkleRoot,
        })
        res.json({ status })
      } catch (err) {
        respondHttpError(res, err, "domain/eligibility/claim")
      }
    },
  )
  return router
}
