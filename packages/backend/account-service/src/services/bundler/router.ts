/**
 * Bundler sub-service routes:
 *   GET  /bundler/info     - open
 *   POST /bundler/bundle   - gated; allowlisted async submit, returns {userOpHash}
 *   POST /bundler/receipt  - open read; {userOpHash} -> {receipt: {txHash, success} | null}
 *
 * The bundle preimage binds a router-computed getUserOpHash (a pre-gate async
 * middleware stashes it on req) — never a body-supplied hash, so the assertion binds
 * the op actually submitted (plan §4.1). Clients poll /receipt for inclusion; the
 * EntryPoint swallows execution reverts, so `success` is the op's own outcome.
 */

import { Router, type RequestHandler } from "express"
import { z } from "zod"
import type { Hex } from "viem"

import { validateRequest } from "../../middleware/validation.js"
import { HttpError, respondHttpError } from "../../httpError.js"
import { requireCredential, type CredentialGateOptions } from "../../gating/credential.js"
import type { AccountServiceLimiters } from "../../gating/rateLimiting.js"
import { UserOpSchema, toPackedUserOp } from "../userOp.js"
import { opAllowlist, type OpAllowlistConfig } from "../opAllowlist.js"
import type { BundlerService } from "./bundler_service.js"

const KeyIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9+/_=-]+$/, "keyId must be a base64/base64url App-Attest key id")

const BundleSchema = z.object({ keyId: KeyIdSchema, userOp: UserOpSchema })

const ReceiptSchema = z.object({
  userOpHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "userOpHash must be 0x 32-byte hex"),
})

export const BUNDLER_BUNDLE_PREIMAGE = (userOpHash: string) =>
  `OBSIDION_ACCT_AUTH_V1:BUNDLE:${userOpHash.toLowerCase()}`

export function createBundlerRouter(
  service: BundlerService,
  allowlist: OpAllowlistConfig,
  gateDeps: Omit<CredentialGateOptions, "preimage">,
  limiters: Pick<AccountServiceLimiters, "onboardingGated" | "subject" | "receipt">,
): Router {
  const router = Router()

  router.get("/info", (_req, res) => {
    res.json(service.getInfo())
  })

  // Pre-gate: compute getUserOpHash for the submitted op so the gate binds the op
  // actually submitted.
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
    preimage: (req) =>
      BUNDLER_BUNDLE_PREIMAGE((req as { computedUserOpHash?: Hex }).computedUserOpHash ?? "0x"),
  })

  router.post(
    "/bundle",
    limiters.onboardingGated,
    validateRequest(BundleSchema),
    computeUserOpHash,
    bundleGate,
    // Submission is a metered upstream call, so it carries the same per-subject volume bound as
    // sponsorship. The quota ledger itself is not consulted here: a bundleable op already holds
    // a grant issued through /paymaster/sponsor, where the slot was accounted.
    limiters.subject,
    async (req, res) => {
      try {
        const userOp = toPackedUserOp(req.body.userOp)
        // Re-validate the op shape at submit (defense in depth with /sponsor).
        const allow = opAllowlist(userOp, allowlist)
        if (!allow.ok) throw new HttpError(400, `op not allowlisted: ${allow.reason}`)
        // The credential authorized only computedUserOpHash; a bundler that answers with a hash
        // for a different op would let the client poll and trust the wrong operation's receipt.
        const { userOpHash: bundledHash } = await service.bundle(userOp)
        const computedUserOpHash = (req as { computedUserOpHash?: Hex }).computedUserOpHash as Hex
        if (bundledHash.toLowerCase() !== computedUserOpHash.toLowerCase()) {
          console.error("[bundler/bundle] returned userOpHash mismatch", {
            computedUserOpHash,
            bundledHash,
          })
          throw new HttpError(502, "bundler returned userOpHash for a different operation")
        }
        res.json({ userOpHash: computedUserOpHash })
      } catch (err) {
        // A bundler refusal (Pimlico validation error, self-mode handleOps revert) is an
        // upstream failure, not an internal one.
        if (!(err instanceof HttpError)) {
          console.error("[bundler/bundle] submit failed:", err)
          res.status(502).json({ error: "bundling failed (op validation rejected)" })
          return
        }
        respondHttpError(res, err, "bundler/bundle")
      }
    },
  )

  router.post(
    "/receipt",
    limiters.receipt,
    validateRequest(ReceiptSchema),
    async (req, res) => {
      try {
        res.json({ receipt: await service.getReceipt(req.body.userOpHash as Hex) })
      } catch (err) {
        respondHttpError(res, err, "bundler/receipt")
      }
    },
  )

  return router
}
