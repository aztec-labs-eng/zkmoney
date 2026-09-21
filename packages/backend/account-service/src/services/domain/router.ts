/**
 * Domain sub-service routes:
 *   GET  /domain/info       - open; reports registry + chainId + domainOwner
 *   GET  /domain/available  - open; global availability probe (available / reserved / blocked),
 *                             issues nothing — a pre-commit check before the passkey ceremony
 *   GET  /domain/account    - open; the OxideAccount predicted for a bootstrap EOA — the subject a
 *                             reservation must bind so the wallet's later sign replays it
 *   POST /domain/sign       - gated; the EIP-712 NameClaim {signature, nonce, deadline}, quoted
 *                             against the subject's recorded entitlement
 *   POST /domain/reservation - gated, read-only; the name hashes the subject has claimed, so
 *                             sign-in can tell which of a passkey's keys holds a signup, and the
 *                             live holds its claim was signed for, each with its end, which the
 *                             campaign recovers from
 *   POST /domain/entitlements - shared-token; the campaign records that a subject earned their tag.
 *                             Unmounted when no token is configured
 *
 * Middleware order matters: rate-limit (per viewer, charged per distinct name) -> validate ->
 * credential gate (bootstrap-key signature) -> handler (sign). The gate's clientDataHash binds the
 * signature to this exact (nameHash, userAddress).
 */

import { timingSafeEqual } from "crypto"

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

const KEY_ID = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be the credential's declared subject")

const SignSchema = z.object({
  keyId: KEY_ID,
  nameHash: z.string().regex(NAME_HASH_HEX, "nameHash must be a 0x 32-byte hex string"),
  userAddress: z.string().regex(ADDRESS, "userAddress must be a 0x 20-byte address"),
  grantToken: z.string().min(1).max(128).optional(),
})

const ReservationSchema = z.object({
  keyId: KEY_ID,
  timestamp: z.number().int(),
})

const AvailableSchema = z.object({
  nameHash: z.string().regex(NAME_HASH_HEX, "nameHash must be a 0x 32-byte hex string"),
})

const AccountSchema = z.object({
  bootstrap: z.string().regex(ADDRESS, "bootstrap must be a 0x 20-byte address"),
})

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

export const DOMAIN_RESERVATION_PREIMAGE = (subject: string, timestamp: number) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVATION:${subject.toLowerCase()}:${timestamp}`

/** How far a lookup's signed timestamp may sit from this server's clock. The preimage has no
 * nonce, so this is what stops a captured lookup being replayed indefinitely. */
export const RESERVATION_FRESHNESS_SECONDS = 300

/** Camps the campaign may record. Both earn the same schedule; the value is kept for operators
 * reading the table, not to branch on. */
const EntitlementSchema = z.object({
  subject: z.string().regex(ADDRESS, "subject must be a 0x 20-byte address"),
  camp: z.enum(["zkmoney", "invites"]),
})

export function createDomainRouter(
  service: DomainService,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiters: Pick<AccountServiceLimiters, "onboardingGated" | "onboardingRequests">,
  entitlementsToken: string,
): Router {
  const router = Router()

  /**
   * Server-to-server write from the campaign: "this subject earned the tag". Gated by a shared
   * bearer token, not the bootstrap-key credential — the caller is a service, and no user request
   * may reach it. An unset token leaves the route unmounted, so a deployment that never configured
   * one cannot be written to at all.
   */
  if (entitlementsToken) {
    router.post("/entitlements", validateRequest(EntitlementSchema), async (req, res) => {
      const presented = (req.header("authorization") ?? "").replace(/^Bearer /, "")
      const expected = entitlementsToken
      const ok =
        presented.length === expected.length &&
        timingSafeEqual(Buffer.from(presented), Buffer.from(expected))
      if (!ok) {
        res.status(401).json({ error: "unauthorized" })
        return
      }
      try {
        const created = await service.grantEntitlement(req.body.subject, req.body.camp)
        res.json({ created })
      } catch (err) {
        respondHttpError(res, err, "domain/entitlements")
      }
    })
  }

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

  /**
   * The claim ledger key, namespaced by the gate-verified credential kind. Only test mode, where
   * the gate is a pass-through, may reach a handler unstamped — anywhere else it means the gate let
   * an unverified caller through.
   */
  const ledgerKey = (req: Request): string => {
    const ctx = req as Request & CredentialContext
    if (!ctx.credentialKind && !gateDeps.testMode) {
      throw new Error("gated request reached the handler with no verified credential kind")
    }
    return `${ctx.credentialKind ?? "test"}:${req.body.keyId}`
  }

  const gate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => DOMAIN_SIGN_PREIMAGE(req.body.nameHash, req.body.userAddress),
  })

  const reservationGate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => DOMAIN_RESERVATION_PREIMAGE(req.body.keyId, req.body.timestamp),
  })

  const freshTimestamp: RequestHandler = (req, res, next) => {
    const skew = Math.abs(Math.floor(Date.now() / 1000) - req.body.timestamp)
    if (skew > RESERVATION_FRESHNESS_SECONDS) {
      res.status(401).json({ error: "stale credential" })
      return
    }
    next()
  }

  // Shares the request ceiling with /sign but never the name budget, which would charge every
  // lookup as a nameless body.
  router.post(
    "/reservation",
    limiters.onboardingRequests,
    validateRequest(ReservationSchema),
    reservationGate,
    freshTimestamp,
    async (req, res) => {
      try {
        const key = ledgerKey(req)
        res.json({
          nameHashes: await service.claimedNames(key),
          issued: await service.issuedHolds(key),
        })
      } catch (err) {
        respondHttpError(res, err, "domain/reservation")
      }
    },
  )

  router.post(
    "/sign",
    limiters.onboardingGated,
    validateRequest(SignSchema),
    gate,
    async (req, res) => {
      try {
        const ctx = req as Request & CredentialContext
        const out = await service.signName({
          keyId: ledgerKey(req),
          nameHash: req.body.nameHash,
          userAddress: req.body.userAddress,
          // Test mode runs the gate as a pass-through and stamps no subject; the caller's keyId
          // stands in there, where nothing is a security property anyway.
          credentialSubject: (ctx.credentialSubject ?? req.body.keyId) as `0x${string}`,
          grantToken: req.body.grantToken,
        })
        res.json(out)
      } catch (err) {
        respondHttpError(res, err, "domain/sign")
      }
    },
  )

  return router
}
