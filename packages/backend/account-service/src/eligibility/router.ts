/**
 *   POST /domain/eligibility/claim - gated; burns a past zk.money user's eligibility nullifier for the
 *                                    subject's entitlement. The proof's public `owner` must be the subject.
 *   POST /domain/eligibility/grant - ungated; burns the nullifier once, on the tag chosen before any
 *                                    passkey, and returns a grant the later claim spends at the drawn
 *                                    price. Sent again for the same tag, it re-issues the grant while
 *                                    unspent. The proof is the credential; its `owner` is unused.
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
  /** The circuit's public inputs in ABI order: merkle_root, category, owner, then the signature and
   * address nullifiers. */
  publicInputs: z.tuple([FIELD, FIELD, FIELD, FIELD, FIELD]),
})

const PastUserGrantSchema = PastUserSchema.omit({ keyId: true }).extend({
  nameHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "nameHash must be a 0x 32-byte hex"),
})

export interface PastUserDeps {
  root: Hex
  store: PgEligibilityClaimStore
  /** Mints the name grant a proof's nullifier earns. Absent, the grant route is not mounted. */
  mintGrant?: (
    nameHash: Hex,
    nullifier: bigint,
  ) => Promise<{ grantToken: string; expiresAt: number }>
  /** Refuses a name the grant could not hold, before the nullifier is burned. */
  assertGrantable?: (nameHash: Hex) => Promise<void>
  /** Voids the unspent earned grant `nullifier` holds on the name, so it can earn it again; false
   * when it holds none, another proof's grant included. */
  revokeGrant?: (nameHash: Hex, nullifier: bigint) => Promise<boolean>
}

/** The proof's checks shared by both routes; returns the nullifier to burn. */
async function verifiedProof(req: Request, root: Hex) {
  const [merkleRoot, category, , nullifier] = req.body.publicInputs as Hex[]
  if (BigInt(merkleRoot) !== BigInt(root)) throw new HttpError(400, "past_user_root_mismatch")
  if (BigInt(category) !== BigInt(PAST_USER_CATEGORY)) {
    throw new HttpError(400, "past_user_category")
  }
  const publicInputs = req.body.publicInputs as Hex[]
  if (!(await verifyUltraHonkProof(ELIGIBILITY_VK_BASE64, req.body.proof, publicInputs))) {
    throw new HttpError(400, "past_user_invalid")
  }
  return { merkleRoot, nullifier: BigInt(nullifier) }
}

export function createPastUserRouter(
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiter: RequestHandler,
  { root, store, mintGrant, assertGrantable, revokeGrant }: PastUserDeps,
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
        const owner = (req.body.publicInputs as Hex[])[2]
        if (owner.toLowerCase() !== `0x${subject.slice(2).padStart(64, "0")}`) {
          throw new HttpError(403, "past_user_owner_mismatch")
        }
        const proven = await verifiedProof(req, root)
        const status = await store.claim({ category: PAST_USER_CATEGORY, subject, ...proven })
        res.json({ status })
      } catch (err) {
        respondHttpError(res, err, "domain/eligibility/claim")
      }
    },
  )
  if (mintGrant) {
    router.post(
      "/eligibility/grant",
      limiter,
      validateRequest(PastUserGrantSchema),
      async (req, res) => {
        try {
          const proven = await verifiedProof(req, root)
          const nameHash = (req.body.nameHash as string).toLowerCase() as Hex
          // The proof spends once, on the name it is sent with; the name is what the spend records.
          const spentOn = await store.subjectOf(PAST_USER_CATEGORY, proven.nullifier)
          if (spentOn === undefined) {
            // A spent proof cannot move to another name, so one that is not free is refused first.
            await assertGrantable?.(nameHash)
            await store.claim(
              { category: PAST_USER_CATEGORY, subject: nameHash, ...proven },
              { entitle: false },
            )
          } else if (spentOn === nameHash) {
            // The same name again is a reply that never arrived or a mint that failed: the grant
            // this proof holds unspent is voided and minted afresh, so the proof is not burned for
            // nothing. A grant another proof earned on the name after this one lapsed is not its
            // to void, and a lapsed proof earns nothing more.
            if (!(await revokeGrant?.(nameHash, proven.nullifier))) {
              throw new HttpError(409, "past_user_claimed")
            }
          } else {
            throw new HttpError(409, "past_user_claimed")
          }
          res.json(await mintGrant(nameHash, proven.nullifier))
        } catch (err) {
          respondHttpError(res, err, "domain/eligibility/grant")
        }
      },
    )
  }
  return router
}
