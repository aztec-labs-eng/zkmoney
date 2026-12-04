/**
 * Domain sub-service routes:
 *   GET  /domain/info       - open; reports registry + chainId + domainOwner
 *   GET  /domain/available  - open; global availability probe (available / reserved / blocked)
 *                             plus blocklist flag; issues nothing before the passkey ceremony
 *   POST /domain/available  - open; same probe plus read-only validation of a name grant
 *   POST /domain/draw       - open; a random free name with the grant that prices it, for a
 *                             wallet entering with no passkey yet
 *   GET  /domain/account    - open; the OxideAccount predicted for a bootstrap EOA — the subject a
 *                             reservation must bind so the wallet's later sign replays it
 *   POST /domain/sign       - gated; the EIP-712 NameClaim {signature, nonce, deadline}, quoted
 *                             against the subject's recorded entitlement
 *   POST /domain/golden-ticket - gated; burns a paylink ticket for the subject's entitlement. On the
 *                             request ceiling only: it names no name, so it spends no name budget.
 *                             503 ticket_paused while ACCOUNT_GOLDEN_TICKET_PAUSED is set
 *   POST /domain/link-ticket - gated; burns the ticket of a link SIPA we funded for the subject's
 *                             entitlement, on the request ceiling as the golden ticket is. 503
 *                             ticket_paused while ACCOUNT_LINK_TICKET_PAUSED is set
 *   POST /domain/reservation - gated, read-only; the name hashes the subject has claimed, so
 *                             sign-in can tell which of a passkey's keys holds a signup, and the
 *                             live holds its claim was signed for, each with its end, which the
 *                             campaign recovers from
 *
 * Middleware order matters: rate-limit (per viewer, charged per distinct name) -> validate ->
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
import { HttpError } from "../../httpError.js"
import type { PgGoldenTicketStore } from "../../stores/PgGoldenTicketStore.js"
import {
  acceptedClassIds,
  type GoldenTicketChain,
  type GoldenTicketConfig,
  goldenTicketPublicInputs,
  type ReviewedClassIds,
  verifyGoldenTicketProof,
} from "../../goldenTicket/verifier.js"
import {
  type LinkTicketChain,
  type LinkTicketConfig,
  verifyLinkTicket,
} from "../../linkTicket/linkTicket.js"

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
const AvailableGrantSchema = AvailableSchema.extend({
  grantToken: z.string().min(1).max(128),
  bootstrap: z.string().regex(ADDRESS).optional(),
})

const AccountSchema = z.object({
  bootstrap: z.string().regex(ADDRESS, "bootstrap must be a 0x 20-byte address"),
})

const DrawSchema = z.object({
  ensDomain: z
    .string()
    .max(253)
    .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/, "ensDomain must be a lowercase dotted domain"),
})

export const DOMAIN_SIGN_PREIMAGE = (nameHash: string, userAddress: string) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${userAddress.toLowerCase()}`

export const GOLDEN_TICKET_PREIMAGE = (nullifier: string, owner: string) =>
  `OBSIDION_ACCT_AUTH_V1:GOLDEN_TICKET:${nullifier.toLowerCase()}:${owner.toLowerCase()}`

const GoldenTicketSchema = z.object({
  keyId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be the credential's declared subject"),
  proof: z.string().regex(/^0x(?:[0-9a-fA-F]{2}){1,65536}$/, "proof must be 0x hex bytes"),
  root: z.string().regex(NAME_HASH_HEX, "root must be a 0x 32-byte hex string"),
  blockNumber: z.number().int().nonnegative(),
  owner: z.string().regex(ADDRESS, "owner must be a 0x 20-byte address"),
  nullifier: z.string().regex(NAME_HASH_HEX, "nullifier must be a 0x 32-byte hex string"),
  /** Direct then email class ids the proof was made for; absent means the current pair. */
  classIds: z
    .tuple([
      z.string().regex(NAME_HASH_HEX, "classIds must be 0x 32-byte hex strings"),
      z.string().regex(NAME_HASH_HEX, "classIds must be 0x 32-byte hex strings"),
    ])
    .optional(),
})

/** What the golden ticket route needs beyond the domain service; absent, the route is unmounted. */
export interface GoldenTicketDeps {
  config: GoldenTicketConfig
  store: PgGoldenTicketStore
  chain: GoldenTicketChain
  /** Older paylink classes the version's reviewed manifest lists, fetched on first need. */
  reviewedClassIds: ReviewedClassIds
}

export const LINK_TICKET_PREIMAGE = (linkKey: string, funder: string, expiry: string, owner: string) =>
  `OBSIDION_ACCT_AUTH_V1:LINK_TICKET:${linkKey.toLowerCase()}:${funder.toLowerCase()}:${expiry}:${owner.toLowerCase()}`

const LinkTicketSchema = z.object({
  keyId: KEY_ID,
  owner: z.string().regex(ADDRESS, "owner must be a 0x 20-byte address"),
  linkKey: z.string().regex(ADDRESS, "linkKey must be a 0x 20-byte address"),
  funder: z.string().regex(ADDRESS, "funder must be a 0x 20-byte address"),
  /** Unix seconds, as a decimal string: the link SIPA's expiry is a uint64. */
  expiry: z.string().regex(/^(0|[1-9]\d{0,19})$/, "expiry must be a base-10 integer"),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, "signature must be a 65-byte hex string"),
})

/** What the link ticket route needs beyond the domain service; absent, the route is unmounted. */
export interface LinkTicketDeps {
  config: LinkTicketConfig
  store: Pick<PgGoldenTicketStore, "redeem">
  chain: LinkTicketChain
}

export const DOMAIN_RESERVATION_PREIMAGE = (subject: string, timestamp: number) =>
  `OBSIDION_ACCT_AUTH_V1:DOMAIN_RESERVATION:${subject.toLowerCase()}:${timestamp}`

/** How far a lookup's signed timestamp may sit from this server's clock. The preimage has no
 * nonce, so this is what stops a captured lookup being replayed indefinitely. */
export const RESERVATION_FRESHNESS_SECONDS = 300

export function createDomainRouter(
  service: DomainService,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiters: Pick<
    AccountServiceLimiters,
    "onboardingGated" | "onboardingRequests" | "availability" | "draw"
  >,
  goldenTicket?: GoldenTicketDeps,
  linkTicket?: LinkTicketDeps,
): Router {
  const router = Router()

  if (linkTicket) {
    router.post(
      "/link-ticket",
      limiters.onboardingRequests,
      validateRequest(LinkTicketSchema),
      requireCredential({
        ...gateDeps,
        preimage: (req) =>
          LINK_TICKET_PREIMAGE(req.body.linkKey, req.body.funder, req.body.expiry, req.body.owner),
      }),
      async (req, res) => {
        try {
          const ctx = req as Request & CredentialContext
          if (!ctx.credentialKind && !gateDeps.testMode) {
            throw new Error("gated request reached the handler with no verified credential kind")
          }
          const { config, chain, store } = linkTicket
          // Refused before anything is read or spent: the ticket stays unredeemed for a later resume.
          if (config.paused) throw new HttpError(503, "ticket_paused")
          const subject = String(ctx.credentialSubject ?? req.body.keyId).toLowerCase()
          const owner = String(req.body.owner).toLowerCase()
          if (owner !== subject) throw new HttpError(403, "ticket_owner_mismatch")
          const nullifier = await verifyLinkTicket(config, chain, service.chainId, {
            args: {
              linkKey: req.body.linkKey as Address,
              funder: req.body.funder as Address,
              expiry: BigInt(req.body.expiry),
            },
            subject,
            signature: req.body.signature as Hex,
          })
          const status = await store.redeem({ nullifier, subject, owner })
          res.json({ status })
        } catch (err) {
          respondHttpError(res, err, "domain/link-ticket")
        }
      },
    )
  }

  if (goldenTicket) {
    router.post(
      "/golden-ticket",
      limiters.onboardingRequests,
      validateRequest(GoldenTicketSchema),
      requireCredential({
        ...gateDeps,
        preimage: (req) => GOLDEN_TICKET_PREIMAGE(req.body.nullifier, req.body.owner),
      }),
      async (req, res) => {
        try {
          const ctx = req as Request & CredentialContext
          if (!ctx.credentialKind && !gateDeps.testMode) {
            throw new Error("gated request reached the handler with no verified credential kind")
          }
          const { config, chain, store, reviewedClassIds } = goldenTicket
          // Refused before anything is read or spent: the ticket stays unredeemed for a later resume.
          if (config.paused) throw new HttpError(503, "ticket_paused")
          const subject = String(ctx.credentialSubject ?? req.body.keyId).toLowerCase()
          const owner = String(req.body.owner).toLowerCase()
          // The proof names the redeemer; only the key that signed this request may spend it.
          if (owner !== subject) throw new HttpError(403, "ticket_owner_mismatch")
          const classIds = await acceptedClassIds(config, reviewedClassIds, req.body.classIds)

          const latest = await chain.latestBlock()
          const blockNumber = Number(req.body.blockNumber)
          if (blockNumber > latest || latest - blockNumber > config.rootWindowBlocks) {
            throw new HttpError(400, "ticket_root_stale")
          }
          const root = await chain.noteHashTreeRoot(blockNumber)
          if (!root || root.toLowerCase() !== String(req.body.root).toLowerCase()) {
            throw new HttpError(400, "ticket_root_mismatch")
          }

          const publicInputs = goldenTicketPublicInputs(config, {
            root: req.body.root as Hex,
            owner: owner as Address,
            nullifier: req.body.nullifier as Hex,
            classIds,
          })
          if (!(await verifyGoldenTicketProof(req.body.proof as Hex, publicInputs))) {
            throw new HttpError(400, "ticket_invalid")
          }

          const status = await store.redeem({ nullifier: req.body.nullifier, subject, owner })
          res.json({ status })
        } catch (err) {
          respondHttpError(res, err, "domain/golden-ticket")
        }
      },
    )
  }

  router.get("/info", (_req, res) => {
    res.json({
      service: "domain",
      registry: service.registry,
      chainId: service.chainId.toString(),
      domainOwner: service.domainOwner,
      domainOwnerPubKey: service.domainOwnerPubKey,
      // What a link must hold to buy the reduced schedule, and the schedule a ticket buys, so the
      // wallet can size the slice before it spends one; null when tickets are not accepted or
      // are paused, so a visitor is offered an ordinary signup instead.
      goldenTicket:
        goldenTicket && !goldenTicket.config.paused
          ? {
              threshold: goldenTicket.config.threshold.toString(),
              schedule: {
                fee: service.ticketSchedule.fee.toString(),
                minDeposit: service.ticketSchedule.minDeposit.toString(),
              },
            }
          : null,
      // The links that buy the same schedule: which factory makes them, what they must hold and
      // who funds them; null when link tickets are not accepted or are paused.
      linkTicket:
        linkTicket && !linkTicket.config.paused
          ? {
              factory: linkTicket.config.factory,
              token: linkTicket.config.token,
              threshold: linkTicket.config.threshold.toString(),
              funders: linkTicket.config.funders,
              schedule: {
                fee: service.ticketSchedule.fee.toString(),
                minDeposit: service.ticketSchedule.minDeposit.toString(),
              },
            }
          : null,
    })
  })

  // Unauthenticated pre-commit probe: no claim, no signature — just the global blocklist +
  // reservation state, so the campaign can show "taken" before the passkey ceremony.
  router.get(
    "/available",
    limiters.availability,
    validateRequest(AvailableSchema, "query"),
    async (req, res) => {
      try {
        res.json(await service.checkAvailability(String(req.query.nameHash) as Hex))
      } catch (err) {
        respondHttpError(res, err, "domain/available")
      }
    },
  )

  router.post(
    "/available",
    limiters.onboardingRequests,
    validateRequest(AvailableGrantSchema),
    async (req, res) => {
      try {
        res.json(
          await service.checkAvailability(
            req.body.nameHash as Hex,
            req.body.grantToken,
            req.body.bootstrap,
          ),
        )
      } catch (err) {
        respondHttpError(res, err, "domain/available")
      }
    },
  )

  router.post("/draw", limiters.draw, validateRequest(DrawSchema), async (req, res) => {
    try {
      res.json(await service.drawName(req.body.ensDomain))
    } catch (err) {
      respondHttpError(res, err, "domain/draw")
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
