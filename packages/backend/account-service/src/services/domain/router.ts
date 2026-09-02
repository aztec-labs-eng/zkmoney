/**
 * Domain sub-service routes:
 *   GET  /domain/info       - open; reports registry + chainId + domainOwner
 *   GET  /domain/available  - open; global availability probe (available / reserved / blocked),
 *                             issues nothing — a pre-commit check before the passkey ceremony
 *   GET  /domain/account    - open; the OxideAccount predicted for a bootstrap EOA — the subject a
 *                             reservation must bind so the wallet's later sign replays it
 *   POST /domain/sign       - gated; the EIP-712 NameClaim {signature, nonce, deadline} plus an
 *                             optional campaign fee waiver
 *
 * Middleware order matters: rate-limit (per IP, charged per distinct name) -> validate ->
 * credential gate (bootstrap-key signature) -> handler (sign). The gate's clientDataHash binds the
 * signature to this exact (nameHash, userAddress).
 */

import { Router, type Request, type RequestHandler } from "express"
import { z } from "zod"
import type { Address, Hex } from "viem"

import { validateRequest } from "../../middleware/validation.js"
import { respondHttpError } from "../../httpError.js"
import {
  requireCredential,
  type CredentialContext,
  type CredentialGateOptions,
} from "../../gating/credential.js"
import { NAME_HASH_HEX, type AccountServiceLimiters } from "../../gating/rateLimiting.js"
import type { DomainService } from "./domain_service.js"

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const SignSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be the credential's declared subject"),
  nameHash: z.string().regex(NAME_HASH_HEX, "nameHash must be a 0x 32-byte hex string"),
  userAddress: z.string().regex(ADDRESS, "userAddress must be a 0x 20-byte address"),
  /** The campaign's signed word that this subject earned the reduced schedule. Optional: without
   * it the name is quoted the standard schedule. */
  campaignStatus: z
    .object({
      camp: z.number().int(),
      subject: z.string().regex(ADDRESS),
      nameHash: z.string().regex(HEX32),
      issuedAt: z.string().regex(/^\d+$/),
      expiry: z.string().regex(/^\d+$/),
      signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
    })
    .optional(),
})

const AvailableSchema = z.object({
  nameHash: z.string().regex(NAME_HASH_HEX, "nameHash must be a 0x 32-byte hex string"),
})

const AccountSchema = z.object({
  bootstrap: z.string().regex(ADDRESS, "bootstrap must be a 0x 20-byte address"),
})

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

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

  router.get("/account", validateRequest(AccountSchema, "query"), (req, res) => {
    try {
      res.json({ account: service.predictAccount(String(req.query.bootstrap) as Address) })
    } catch (err) {
      respondHttpError(res, err, "domain/account")
    }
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
          // Test mode runs the gate as a pass-through and stamps no subject; the caller's keyId
          // stands in there, where nothing is a security property anyway.
          credentialSubject: (ctx.credentialSubject ?? req.body.keyId) as `0x${string}`,
          campaignStatus: req.body.campaignStatus,
        })
        res.json(out)
      } catch (err) {
        respondHttpError(res, err, "domain/sign")
      }
    },
  )

  return router
}
