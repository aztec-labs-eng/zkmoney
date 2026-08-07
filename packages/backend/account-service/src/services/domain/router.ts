/**
 * Domain sub-service routes:
 *   GET  /domain/info   - open; reports registry + chainId + domainOwner
 *   POST /domain/sign   - gated; returns the EIP-712 NameClaim {signature, nonce, deadline}
 *
 * Middleware order matters: rate-limit (by IP) -> validate -> credential gate
 * (CAS the counter) -> handler (name binding, then sign). The gate's clientDataHash binds the
 * assertion to this exact (nameHash, userAddress) per plan §4.1.
 *
 * A credential that vouches for an identity may only claim that identity's name: the session
 * stores a peppered digest of the handle's wire nameHash (never the handle), the handler hashes
 * the incoming nameHash the same way and 403s a mismatch, so the domainOwner never signs a claim
 * for a name the identity provider didn't vouch for (DESIGN.md §3.5). The binding travels with the
 * digest, not the credential kind — a credential that resolves none (App Attest) claims free-form
 * tags.
 */

import { Router, type Request, type RequestHandler } from "express"
import { z } from "zod"

import { validateRequest } from "../../middleware/validation.js"
import { HttpError, respondHttpError } from "../../httpError.js"
import {
  requireCredential,
  type CredentialContext,
  type CredentialGateOptions,
} from "../../gating/credential.js"
import type { AccountServiceLimiters } from "../../gating/rateLimiting.js"
import type { IdentityHasher } from "../../stores/identityHash.js"
import { boundNameDigest } from "./wireNameHash.js"
import type { DomainService } from "./domain_service.js"

const HEX32 = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const SignSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id"),
  nameHash: z.string().regex(HEX32, "nameHash must be a 0x 32-byte hex string"),
  userAddress: z.string().regex(ADDRESS, "userAddress must be a 0x 20-byte address"),
})

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

export function createDomainRouter(
  service: DomainService,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiters: Pick<AccountServiceLimiters, "onboardingGated">,
  /** Hashes the incoming nameHash for the bound-name check; must be the hasher sessions were minted with. */
  hasher?: IdentityHasher,
): Router {
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json({
      service: "domain",
      registry: service.registry,
      chainId: service.chainId.toString(),
      domainOwner: service.domainOwner,
      domainOwnerPubKey: service.domainOwnerPubKey,
    })
  })

  const gate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => DOMAIN_SIGN_PREIMAGE(req.body.nameHash, req.body.userAddress),
  })

  router.post(
    "/sign",
    limiters.onboardingGated,
    validateRequest(SignSchema),
    gate,
    async (req, res) => {
      try {
        // Ledger key is namespaced by the gate-verified credential kind so the App-Attest and
        // X-session subject spaces cannot collide. Only test mode, where the gate is a
        // pass-through, may reach the handler unstamped — anywhere else it means the gate let an
        // unverified caller through, and writing it under a guessable prefix would hide that.
        const ctx = req as Request & CredentialContext
        if (!ctx.credentialKind && !gateDeps.testMode) {
          throw new Error("gated request reached the handler with no verified credential kind")
        }
        const boundName = ctx.credentialBoundName
        if (boundName) {
          // A missing hasher on a tier that mints bound sessions is a wiring bug; refuse rather
          // than skip the binding.
          if (!hasher) throw new HttpError(403, "name binding unavailable — try again later")
          if (!boundNameDigest(hasher, req.body.nameHash).equals(boundName)) {
            throw new HttpError(403, "this sign-in may only claim its verified X handle")
          }
        }
        const out = await service.signName({
          keyId: `${ctx.credentialKind ?? "test"}:${req.body.keyId}`,
          nameHash: req.body.nameHash,
          userAddress: req.body.userAddress,
        })
        res.json(out)
      } catch (err) {
        respondHttpError(res, err, "domain/sign")
      }
    },
  )

  return router
}
