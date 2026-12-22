import { Router, type Request, type RequestHandler } from "express"
import type { PoolClient } from "pg"
import { z } from "zod"
import { recoverMessageAddress, type Hex } from "viem"
import {
  BN254_FR_MODULUS,
  ELIGIBILITY_SIGN_MESSAGE,
  ELIGIBILITY_VK_BASE64,
} from "@obsidion/core/constants"

import { validateRequest } from "../middleware/validation.js"
import { HttpError, respondHttpError } from "../httpError.js"
import {
  requireCredential,
  type CredentialContext,
  type CredentialGateOptions,
} from "../gating/credential.js"
import { verifyUltraHonkProof } from "../goldenTicket/verifier.js"
import type { PgEligibilityClaimStore } from "./PgEligibilityClaimStore.js"
import type { PgPastUserLinkStore } from "./PgPastUserLinkStore.js"
import { signatureNullifier } from "./signatureNullifier.js"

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
  publicInputs: z.tuple([FIELD, FIELD, FIELD, FIELD]),
})

const PastUserLinkSchema = z.object({
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, "signature must be 0x 65-byte hex"),
})

const PastUserGrantSchema = PastUserSchema.omit({ keyId: true }).extend({
  nameHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "nameHash must be a 0x 32-byte hex"),
})

export interface PastUserDeps {
  root: Hex
  store: PgEligibilityClaimStore
  mintGrant?: (
    nameHash: Hex,
    nullifier: bigint,
  ) => Promise<{ grantToken: string; expiresAt: number }>
  assertGrantable?: (nameHash: Hex) => Promise<void>
  revokeGrant?: (nameHash: Hex, nullifier: bigint) => Promise<boolean>
  holdsGrant?: (nameHash: Hex, nullifier: bigint) => Promise<boolean>
  listed: (address: Hex) => Promise<boolean>
  links?: Pick<PgPastUserLinkStore, "assign">
  claimLinkViewer?: (req: Request, client: PoolClient) => Promise<boolean>
}

const NAME_HASH = /^0x[0-9a-f]{64}$/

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

async function signer(signature: Hex): Promise<Hex> {
  try {
    return await recoverMessageAddress({ message: ELIGIBILITY_SIGN_MESSAGE, signature })
  } catch {
    throw new HttpError(400, "past_user_invalid")
  }
}

export function createPastUserRouter(
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiter: RequestHandler,
  {
    root,
    store,
    mintGrant,
    assertGrantable,
    revokeGrant,
    holdsGrant,
    listed,
    links,
    claimLinkViewer,
  }: PastUserDeps,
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
  router.post(
    "/eligibility/link",
    limiter,
    validateRequest(PastUserLinkSchema),
    async (req, res) => {
      try {
        const signature = req.body.signature as Hex
        const address = await signer(signature)
        if (!(await listed(address))) throw new HttpError(404, "past_user_not_listed")
        const nullifier = await signatureNullifier(signature)
        const spentOn = await store.subjectOf(PAST_USER_CATEGORY, nullifier)
        const onName = typeof spentOn === "string" && NAME_HASH.test(spentOn)
        const spent =
          spentOn !== undefined && !(onName && (await holdsGrant?.(spentOn as Hex, nullifier)))
        const link = await links?.assign(
          address,
          claimLinkViewer && ((client) => claimLinkViewer(req, client)),
        )
        res.json({ ...(link === undefined ? {} : { link }), ...(spent ? { spent: true } : {}) })
      } catch (err) {
        respondHttpError(res, err, "domain/eligibility/link")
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
          const spentOn = await store.subjectOf(PAST_USER_CATEGORY, proven.nullifier)
          if (spentOn === undefined) {
            await assertGrantable?.(nameHash)
            await store.claim(
              { category: PAST_USER_CATEGORY, subject: nameHash, ...proven },
              { entitle: false },
            )
          } else if (spentOn === nameHash) {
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
