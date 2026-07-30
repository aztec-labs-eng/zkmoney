/**
 * Bundler sub-service routes:
 *   GET  /bundler/info     - open; advertises the userOp gasFees floor
 *   GET  /bundler/status   - open (own limiter + short-TTL cache); chain-derived {deployed, registered}
 *   POST /bundler/deploy   - gated; idempotent CREATE2 deploy of the account (wait:false → submit-only)
 *   POST /bundler/bundle   - gated; allowlisted inline handleOps relay (wait:false → 202 at submission)
 *
 * The deploy preimage binds the bootstrap address so a replayed assertion can't swap
 * the account being deployed. The bundle preimage binds a router-computed getUserOpHash
 * (a pre-gate async middleware stashes it on req) — never a body-supplied hash, so the
 * assertion binds the op actually relayed (plan §4.1).
 */

import { Router, type RequestHandler } from "express"
import { z } from "zod"
import { type Address, type Hex, encodeAbiParameters, keccak256, parseAbiParameters } from "viem"

import { validateRequest } from "../../middleware/validation.js"
import { respondHttpError } from "../../httpError.js"
import { requireGasUnderCeiling, type GasGate } from "../../gasGate.js"
import { requireCredential, type CredentialGateOptions } from "../../gating/credential.js"
import { onboardingLimiter, statusLimiter } from "../../gating/rateLimiting.js"
import { UserOpSchema, toPackedUserOp } from "../userOp.js"
import { BundlerService } from "./bundler_service.js"

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const KeyIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id")

// `wait` changes response timing only — never what is signed, validated, or submitted — so it
// is deliberately NOT bound into the App-Attest preimages below.
const DeploySchema = z.object({
  keyId: KeyIdSchema,
  bootstrap: z.string().regex(ADDRESS, "bootstrap must be a 0x 20-byte address"),
  wait: z.boolean().optional(),
})

const BundleSchema = z.object({ keyId: KeyIdSchema, userOp: UserOpSchema, wait: z.boolean().optional() })

const StatusQuerySchema = z.object({
  account: z.string().regex(ADDRESS, "account must be a 0x 20-byte address"),
  nameHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "nameHash must be a 0x 32-byte hash"),
  // Optional: the client's stored deploy tx, probed on this service's (the submitter's) RPC so the
  // resume driver's re-POST decision doesn't depend on the client's own RPC seeing a pending tx.
  deployTx: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "deployTx must be a 0x 32-byte hash").optional(),
})

// Short-TTL, size-capped response cache so client polling (and key-spraying) cannot amplify L1
// RPC load. Entries are per (account, nameHash); the crude full clear on overflow is fine at
// this cardinality.
const STATUS_CACHE_TTL_MS = 4_000
const STATUS_CACHE_MAX = 1_000

export const BUNDLER_DEPLOY_PREIMAGE = (canonicalHash: string) =>
  `OBSIDION_ACCT_AUTH_V1:DEPLOY:${canonicalHash.toLowerCase()}`

export const BUNDLER_BUNDLE_PREIMAGE = (userOpHash: string) =>
  `OBSIDION_ACCT_AUTH_V1:BUNDLE:${userOpHash.toLowerCase()}`

/** Binds the bootstrap address, so a replayed assertion can't swap the account being deployed. */
export function deployCanonicalHash(body: z.infer<typeof DeploySchema>): Hex {
  return keccak256(encodeAbiParameters(parseAbiParameters("address"), [body.bootstrap as Hex]))
}

export function createBundlerRouter(
  service: BundlerService,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  opts: { asyncEnabled: boolean } = { asyncEnabled: false },
  gasGate: GasGate | null = null,
): Router {
  const router = Router()
  // With async disabled (production until the driving server ships), wait:false degrades to
  // legacy sync — a client flag alone cannot gate a public API surface.
  const effectiveWait = (bodyWait: boolean | undefined): boolean =>
    opts.asyncEnabled ? bodyWait !== false : true
  const statusCache = new Map<
    string,
    { value: { deployed: boolean; registered: boolean; deployTxKnown?: boolean }; expiresAt: number }
  >()

  router.get("/info", (_req, res) => {
    const floor = service.userOpFeeFloor
    res.json({
      service: "bundler",
      bundlerEOA: service.bundlerEOA,
      // Clients build sponsored ops with gasFees at/above this; the sponsor rejects below it.
      userOpGasFeesFloor: {
        maxFeePerGas: floor.maxFeePerGas.toString(),
        maxPriorityFeePerGas: floor.maxPriorityFeePerGas.toString(),
      },
    })
  })

  const deployGate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => BUNDLER_DEPLOY_PREIMAGE(deployCanonicalHash(req.body)),
  })

  router.post(
    "/deploy",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(DeploySchema),
    deployGate,
    requireGasUnderCeiling(gasGate, "bundler/deploy"),
    async (req, res) => {
      try {
        const out = await service.deploy(req.body.bootstrap, { wait: effectiveWait(req.body.wait) })
        res.json(out)
      } catch (err) {
        respondHttpError(res, err, "bundler/deploy")
      }
    },
  )

  router.get("/status", statusLimiter(gateDeps.testMode), async (req, res) => {
    const parsed = StatusQuerySchema.safeParse(req.query)
    if (!parsed.success) {
      res.status(400).json({ error: "account and nameHash query params are required (0x hex)" })
      return
    }
    const account = parsed.data.account as Address
    const nameHash = parsed.data.nameHash as Hex
    const deployTx = parsed.data.deployTx as Hex | undefined
    const key = `${account.toLowerCase()}:${nameHash.toLowerCase()}:${deployTx?.toLowerCase() ?? ""}`
    const hit = statusCache.get(key)
    if (hit && hit.expiresAt > Date.now()) {
      res.json(hit.value)
      return
    }
    try {
      const value = await service.status(account, nameHash, deployTx)
      if (statusCache.size >= STATUS_CACHE_MAX) statusCache.clear()
      statusCache.set(key, { value, expiresAt: Date.now() + STATUS_CACHE_TTL_MS })
      res.json(value)
    } catch (err) {
      respondHttpError(res, err, "bundler/status")
    }
  })

  // Pre-gate: compute getUserOpHash for the relayed op so the gate binds the op
  // actually submitted, and so the handler reuses it (one RPC).
  const computeUserOpHash: RequestHandler = async (req, res, next) => {
    try {
      ;(req as { computedUserOpHash?: Hex }).computedUserOpHash = await service.userOpHash(
        toPackedUserOp(req.body.userOp),
      )
      next()
    } catch {
      res.status(400).json({ error: "could not compute userOpHash for the submitted op" })
    }
  }

  const bundleGate: RequestHandler = requireCredential({
    ...gateDeps,
    preimage: (req) => BUNDLER_BUNDLE_PREIMAGE((req as { computedUserOpHash?: Hex }).computedUserOpHash ?? "0x"),
  })

  router.post(
    "/bundle",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(BundleSchema),
    computeUserOpHash,
    bundleGate,
    // Journaling an op commits the driver to spending on it.
    requireGasUnderCeiling(gasGate, "bundler/bundle"),
    async (req, res) => {
      try {
        const userOpHash = (req as { computedUserOpHash?: Hex }).computedUserOpHash as Hex
        const result = await service.bundle(toPackedUserOp(req.body.userOp), userOpHash, {
          wait: effectiveWait(req.body.wait),
        })
        if ("pending" in result) {
          res.status(202).json(result)
          return
        }
        if (!result.success) {
          res.status(502).json({ ...result, error: "sponsored op reverted on-chain" })
          return
        }
        res.json(result)
      } catch (err) {
        respondHttpError(res, err, "bundler/bundle")
      }
    },
  )

  return router
}
