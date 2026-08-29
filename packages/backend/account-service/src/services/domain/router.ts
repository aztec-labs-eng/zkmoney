/**
 * Domain sub-service routes:
 *   GET  /domain/info       - open; reports registry + chainId + domainOwner
 *   GET  /domain/available  - open; global availability probe (available / reserved / blocked),
 *                             issues nothing — a pre-commit check before the passkey ceremony
 *   POST /domain/reserve    - gated; holds a name without issuing a NameClaim
 *   POST /domain/sign       - gated; the EIP-712 NameClaim {signature, nonce, deadline} plus an
 *                             optional signed registration schedule
 *
 * Middleware order matters: rate-limit (by IP) -> validate -> credential gate (bootstrap-key
 * signature) -> handler. Each gate's clientDataHash binds the signature to its exact request.
 */

import { Router, type Request, type RequestHandler } from "express"
import { z } from "zod"
import type { Hex } from "viem"

import { validateRequest } from "../../middleware/validation.js"
import { respondHttpError } from "../../httpError.js"
import {
  requireCredential,
  type CredentialContext,
  type CredentialGateOptions,
} from "../../gating/credential.js"
import type { AccountServiceLimiters } from "../../gating/rateLimiting.js"
import type { DomainService } from "./domain_service.js"

const HEX32 = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const CredentialSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be the credential's declared subject"),
  nameHash: z.string().regex(HEX32, "nameHash must be a 0x 32-byte hex string"),
})

const SignSchema = CredentialSchema.extend({
  userAddress: z.string().regex(ADDRESS, "userAddress must be a 0x 20-byte address"),
})

const AvailableSchema = z.object({
  nameHash: z.string().regex(HEX32, "nameHash must be a 0x 32-byte hex string"),
})

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`
export const DOMAIN_RESERVE_PREIMAGE = (nameHash: string) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVE:${nameHash.toLowerCase()}`

export function createDomainRouter(
  service: DomainService,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiters: Pick<AccountServiceLimiters, "onboardingGated">,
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

  // Unauthenticated pre-commit probe: no claim, no signature — just the global blocklist +
  // reservation state, so the campaign can show "taken" before the passkey ceremony.
  router.get("/available", validateRequest(AvailableSchema, "query"), async (req, res) => {
    try {
      const status = await service.checkAvailability(String(req.query.nameHash) as Hex)
      res.json({ status })
    } catch (err) {
      respondHttpError(res, err, "domain/available")
    }
  })

  const reserveGate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => DOMAIN_RESERVE_PREIMAGE(req.body.nameHash),
  })

  router.post(
    "/reserve",
    limiters.onboardingGated,
    validateRequest(CredentialSchema),
    reserveGate,
    async (req, res) => {
      try {
        const ctx = req as Request & CredentialContext
        if (!ctx.credentialKind && !gateDeps.testMode) {
          throw new Error("gated request reached the handler with no verified credential kind")
        }
        const out = await service.reserveName({
          keyId: `${ctx.credentialKind ?? "test"}:${req.body.keyId}`,
          nameHash: req.body.nameHash,
        })
        res.json(out)
      } catch (err) {
        respondHttpError(res, err, "domain/reserve")
      }
    },
  )

  const signGate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => DOMAIN_SIGN_PREIMAGE(req.body.nameHash, req.body.userAddress),
  })

  router.post(
    "/sign",
    limiters.onboardingGated,
    validateRequest(SignSchema),
    signGate,
    async (req, res) => {
      try {
        // Ledger key is namespaced by the gate-verified credential kind. Only test mode, where the
        // gate is a pass-through, may reach the handler unstamped — anywhere else it means the
        // gate let an unverified caller through.
        const ctx = req as Request & CredentialContext
        if (!ctx.credentialKind && !gateDeps.testMode) {
          throw new Error("gated request reached the handler with no verified credential kind")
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
