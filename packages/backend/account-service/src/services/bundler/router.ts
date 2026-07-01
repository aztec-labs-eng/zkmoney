/**
 * Bundler sub-service routes:
 *   GET  /bundler/info       - open
 *   POST /bundler/bootstrap  - gated; deploy + upgradeToR1 (409 if already upgraded)
 *   POST /bundler/bundle     - gated; allowlisted inline handleOps relay
 *
 * The bootstrap preimage binds a deterministic full-body encoding so a replayed
 * assertion can't swap metadata/k1Sig. The bundle preimage binds a router-computed
 * getUserOpHash (a pre-gate async middleware stashes it on req) — never a
 * body-supplied hash, so the assertion binds the op actually relayed (plan §4.1).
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

const HEX = /^0x[0-9a-fA-F]*$/
const BYTES32 = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const KeyIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id")

const R1KeySchema = z.object({
  qx: z.string().regex(BYTES32, "qx must be 0x 32-byte hex"),
  qy: z.string().regex(BYTES32, "qy must be 0x 32-byte hex"),
})

const BootstrapSchema = z.object({
  keyId: KeyIdSchema,
  bootstrap: z.string().regex(ADDRESS, "bootstrap must be a 0x 20-byte address"),
  r1Key: R1KeySchema,
  metadata: z.string().regex(HEX, "metadata must be hex"),
  upgradeSignature: z.string().regex(HEX, "upgradeSignature must be hex"),
})

const BundleSchema = z.object({ keyId: KeyIdSchema, userOp: UserOpSchema })

export const BUNDLER_BOOTSTRAP_PREIMAGE = (canonicalHash: string) =>
  `OBSIDION_ACCT_AUTH_V1:BOOTSTRAP:${canonicalHash.toLowerCase()}`

export const BUNDLER_BUNDLE_PREIMAGE = (userOpHash: string) =>
  `OBSIDION_ACCT_AUTH_V1:BUNDLE:${userOpHash.toLowerCase()}`

/** A deterministic hash over every bootstrap field, so a replayed assertion can't swap one. */
export function bootstrapCanonicalHash(body: z.infer<typeof BootstrapSchema>): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("address, bytes32, bytes32, bytes, bytes"), [
      body.bootstrap as Hex,
      body.r1Key.qx as Hex,
      body.r1Key.qy as Hex,
      body.metadata as Hex,
      body.upgradeSignature as Hex,
    ]),
  )
}

export function createBundlerRouter(
  service: BundlerService,
  gateDeps: Omit<AppAttestGateOptions, "preimage">,
): Router {
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json({ service: "bundler", bundlerEOA: service.bundlerEOA })
  })

  const bootstrapGate: RequestHandler = requireAppAttest({
    ...gateDeps,
    preimage: (req) => BUNDLER_BOOTSTRAP_PREIMAGE(bootstrapCanonicalHash(req.body)),
  })

  router.post(
    "/bootstrap",
    onboardingLimiter(gateDeps.testMode),
    validateRequest(BootstrapSchema),
    bootstrapGate,
    async (req, res) => {
      try {
        const out = await service.bootstrap({
          bootstrap: req.body.bootstrap,
          r1Key: req.body.r1Key,
          metadata: req.body.metadata,
          upgradeSignature: req.body.upgradeSignature,
        })
        res.json(out)
      } catch (err) {
        respondError(res, err, "bundler/bootstrap")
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
    res.status(err.status).json({ error: err.message })
  } else {
    console.error(`[${label}] error:`, err)
    res.status(500).json({ error: "internal error" })
  }
}
