/**
 * Bundler sub-service routes:
 *   GET  /bundler/info     - open
 *   POST /bundler/deploy   - gated; idempotent CREATE2 deploy of the account
 *   POST /bundler/bundle   - gated; allowlisted inline handleOps relay
 *
 * The deploy preimage binds the bootstrap address so a replayed assertion can't swap
 * the account being deployed. The bundle preimage binds a router-computed getUserOpHash
 * (a pre-gate async middleware stashes it on req) — never a body-supplied hash, so the
 * assertion binds the op actually relayed (plan §4.1).
 */

import { Router, type RequestHandler } from "express"
import { z } from "zod"
import { type Hex, encodeAbiParameters, keccak256, parseAbiParameters } from "viem"

import { validateRequest } from "../../middleware/validation.js"
import { HttpError } from "../../httpError.js"
import { requireAppAttest, type AppAttestGateOptions } from "../../gating/appAttest.js"
import { onboardingLimiter } from "../../gating/rateLimiting.js"
import { UserOpSchema, toPackedUserOp } from "../userOp.js"
import { BundlerService } from "./bundler_service.js"

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const KeyIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id")

const DeploySchema = z.object({
  keyId: KeyIdSchema,
  bootstrap: z.string().regex(ADDRESS, "bootstrap must be a 0x 20-byte address"),
})

const BundleSchema = z.object({ keyId: KeyIdSchema, userOp: UserOpSchema })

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
  gateDeps: Omit<AppAttestGateOptions, "preimage">,
): Router {
  const router = Router()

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

  const deployGate: RequestHandler = requireAppAttest({
    ...gateDeps,
    preimage: (req) => BUNDLER_DEPLOY_PREIMAGE(deployCanonicalHash(req.body)),
  })

  router.post(
    "/deploy",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(DeploySchema),
    deployGate,
    async (req, res) => {
      try {
        const out = await service.deploy(req.body.bootstrap)
        res.json(out)
      } catch (err) {
        respondError(res, err, "bundler/deploy")
      }
    },
  )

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

  const bundleGate: RequestHandler = requireAppAttest({
    ...gateDeps,
    preimage: (req) => BUNDLER_BUNDLE_PREIMAGE((req as { computedUserOpHash?: Hex }).computedUserOpHash ?? "0x"),
  })

  router.post(
    "/bundle",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(BundleSchema),
    computeUserOpHash,
    bundleGate,
    async (req, res) => {
      try {
        const userOpHash = (req as { computedUserOpHash?: Hex }).computedUserOpHash as Hex
        const result = await service.bundle(toPackedUserOp(req.body.userOp), userOpHash)
        if (!result.success) {
          res.status(502).json({ ...result, error: "sponsored op reverted on-chain" })
          return
        }
        res.json(result)
      } catch (err) {
        respondError(res, err, "bundler/bundle")
      }
    },
  )

  return router
}

function respondError(res: import("express").Response, err: unknown, label: string): void {
  if (err instanceof HttpError) {
    console.warn(`[${label}] refused:`, err.status, err.message)
    res.status(err.status).json({ error: err.message })
  } else {
    console.error(`[${label}] error:`, err)
    res.status(500).json({ error: "internal error" })
  }
}
