/**
 *   POST /domain/eligibility/claim - gated; burns a past zk.money user's eligibility nullifier for the
 *                                    subject's entitlement. The proof's public `owner` must be the subject.
 *   POST /domain/eligibility/grant - ungated; burns the nullifier once, with the grant it mints on the
 *                                    tag chosen before any passkey, which the later claim spends at
 *                                    the drawn price. Sent again for the same tag, it re-issues the
 *                                    grant while unspent. The proof is the credential; its `owner` is
 *                                    unused.
 *   POST /domain/eligibility/link  - ungated; takes a plain signature of the campaign message, not a
 *                                    proof, since the link is kept per old address. Spends nothing and
 *                                    answers with the paylink the signer's address holds, the same one
 *                                    each time, while the supply has one, and `spent` when a proof of
 *                                    that signature was spent before and holds no unspent grant. The
 *                                    signature is never stored. No key or no supply answers no paylink.
 */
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

const PastUserLinkSchema = z.object({
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, "signature must be 0x 65-byte hex"),
})

const PastUserGrantSchema = PastUserSchema.omit({ keyId: true }).extend({
  nameHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "nameHash must be a 0x 32-byte hex"),
})

export interface PastUserDeps {
  root: Hex
  store: PgEligibilityClaimStore
  /** Mints the name grant a proof's nullifier earns, running `spend` in the mint's transaction.
   * Absent, the grant route is not mounted. */
  mintGrant?: (
    nameHash: Hex,
    nullifier: bigint,
    spend: (client: PoolClient) => Promise<void>,
  ) => Promise<{ grantToken: string; expiresAt: number }>
  /** Refuses a name the grant could not hold, before the mint. */
  assertGrantable?: (nameHash: Hex) => Promise<void>
  /** A new token for the unspent earned grant `nullifier` holds on the name; undefined when it
   * holds none, another proof's grant included. */
  reissueGrant?: (
    nameHash: Hex,
    nullifier: bigint,
  ) => Promise<{ grantToken: string; expiresAt: number } | undefined>
  /** Whether `nullifier` holds an unspent earned grant on the name. */
  holdsGrant?: (nameHash: Hex, nullifier: bigint) => Promise<boolean>
  /** Whether `address` is on the past-user list. */
  listed: (address: Hex) => Promise<boolean>
  /** The paylink supply. Absent without the link key, and then the link route answers none. */
  links?: Pick<PgPastUserLinkStore, "assign">
  /** Reserves the viewer window in the new assignment transaction. */
  claimLinkViewer?: (req: Request, client: PoolClient) => Promise<boolean>
}

/** A subject `/grant` spends a proof on: a name hash, not an account. */
const NAME_HASH = /^0x[0-9a-f]{64}$/

/** The proof's checks shared by both proof routes; returns the nullifier to burn. */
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

/** The address that signed the campaign message, or a 400 for a signature that recovers none. */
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
    reissueGrant,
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
        // A spent proof earns no free tag, so the wallet offers only the paylink. A proof whose grant
        // on a tag is unspent is not spent: `/grant` re-issues it for the same tag.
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
          // The proof spends once, on the name it is sent with; the name is what the spend records.
          const spentOn = await store.subjectOf(PAST_USER_CATEGORY, proven.nullifier)
          if (spentOn === undefined) {
            await assertGrantable?.(nameHash)
            // The spend commits only with the grant, so a name the mint cannot hold spends nothing.
            const spend = (client: PoolClient) =>
              store.spendOn(client, { category: PAST_USER_CATEGORY, subject: nameHash, ...proven })
            res.json(await mintGrant(nameHash, proven.nullifier, spend))
          } else if (spentOn === nameHash) {
            // The same name again is a reply that never arrived: the grant this proof holds unspent
            // gets a new token. A grant another proof earned on the name after this one lapsed is
            // not its to re-issue, and a lapsed proof earns nothing more.
            const reissued = await reissueGrant?.(nameHash, proven.nullifier)
            if (!reissued) throw new HttpError(409, "past_user_claimed")
            res.json(reissued)
          } else {
            throw new HttpError(409, "past_user_claimed")
          }
        } catch (err) {
          respondHttpError(res, err, "domain/eligibility/grant")
        }
      },
    )
  }
  return router
}
