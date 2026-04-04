/**
 * Tag Registration Endpoint
 *
 * POST /register-tag — registers a tag (username) mapped to an L2 address.
 *
 * Auth: Schnorr signature over (tag, l2Address, grumpkinPublicKey).
 * Optional: App Attest assertion when enabled and not in test mode.
 */

import { Router, type Request, type Response } from "express"
import { Point } from "@aztec/foundation/curves/grumpkin"

import type { UserStore } from "../stores/UserStore.js"
import type { AppAttestStore } from "../stores/AppAttestStore.js"
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js"
import type { GatewayConfig } from "../utils/config.js"
import { normalizeTag, validateTag } from "../utils/normalizeTag.js"
import {
  computeRegisterMessage,
  verifyTagSignature,
  SchnorrSignature,
} from "../utils/schnorrAuth.js"
import {
  computeRegistrationMessageHash,
  verifyRegistrationSignature,
  validateSpendingPublicKey,
} from "../utils/register.js"

// ── Validation helpers ──────────────────────────────────────────────────────

const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/
const HEX_PREFIX_REGEX = /^0x[0-9a-fA-F]+$/

// ── Route Handler ───────────────────────────────────────────────────────────

export function createRegisterTagRouter(
  userStore: UserStore,
  appAttestVerifier: AppAttestVerifier,
  appAttestStore: AppAttestStore,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.post("/", async (req: Request, res: Response) => {
    try {
      const { tag, l2Address, grumpkinPublicKey, signature, attestAssertion, keyId, spendingPublicKey, viewingKeyNodeXpriv, stealthSignature } =
        req.body as Partial<{
          tag: string
          l2Address: string
          grumpkinPublicKey: string
          signature: string
          attestAssertion: string
          keyId: string
          spendingPublicKey: string
          viewingKeyNodeXpriv: string
          stealthSignature: string
        }>

      // ── Validate required fields ──────────────────────────────────────

      if (!tag || !l2Address || !grumpkinPublicKey || !signature) {
        res.status(400).json({
          error: "Missing required fields: tag, l2Address, grumpkinPublicKey, signature",
        })
        return
      }

      // ── Normalize and validate tag ────────────────────────────────────

      const normalizedTag = normalizeTag(tag)
      const tagValidation = validateTag(normalizedTag)
      if (!tagValidation.valid) {
        res.status(400).json({ error: tagValidation.error })
        return
      }

      // ── Validate l2Address format ─────────────────────────────────────

      if (!L2_ADDRESS_REGEX.test(l2Address)) {
        res.status(400).json({
          error: "Invalid l2Address: must be 0x-prefixed, 66 character hex string",
        })
        return
      }

      // ── Validate grumpkinPublicKey format ─────────────────────────────

      if (!HEX_PREFIX_REGEX.test(grumpkinPublicKey)) {
        res.status(400).json({
          error: "Invalid grumpkinPublicKey: must be 0x-prefixed hex string",
        })
        return
      }

      // ── Reconstruct auth message and verify signature ─────────────────

      if (!config.IS_TEST_MODE) {
        const msg = computeRegisterMessage(normalizedTag, l2Address, grumpkinPublicKey)

        let sig: SchnorrSignature
        try {
          sig = SchnorrSignature.fromString(signature)
        } catch (err) {
          res.status(400).json({
            error: `Invalid signature format: ${err instanceof Error ? err.message : String(err)}`,
          })
          return
        }

        let pubKey: Point
        try {
          pubKey = Point.fromString(grumpkinPublicKey)
        } catch (err) {
          res.status(400).json({
            error: `Invalid grumpkinPublicKey: ${err instanceof Error ? err.message : String(err)}`,
          })
          return
        }

        const valid = await verifyTagSignature(msg, pubKey, sig)
        if (!valid) {
          res.status(401).json({ error: "Invalid signature" })
          return
        }
      }

      // ── App Attest verification ───────────────────────────────────────

      if (config.APP_ATTEST_ENABLED) {
        // If this account has an attested key, require assertion
        const accountAttested = appAttestStore.hasL2Address(l2Address)
        if (accountAttested) {
          if (!attestAssertion || !keyId) {
            res.status(400).json({ error: "App Attest assertion required for attested accounts" })
            return
          }
          const attestMsg = computeRegisterMessage(normalizedTag, l2Address, grumpkinPublicKey)
          const attestValid = await appAttestVerifier.verifyAssertion(
            attestAssertion,
            attestMsg.toString("hex"),
            keyId,
          )
          if (!attestValid) {
            res.status(401).json({ error: "Invalid App Attest assertion" })
            return
          }
          console.log("[registerTag] ✅ App Attest assertion verified for keyId:", keyId)
        } else {
          console.log("[registerTag] No attested key for l2Address, skipping App Attest")
        }
      }

      // ── Verify stealth keys if provided ────────────────────────────────

      if (spendingPublicKey && viewingKeyNodeXpriv) {
        if (!stealthSignature) {
          res.status(400).json({ error: "stealthSignature required when providing stealth keys" })
          return
        }

        // Validate spending public key format
        const pubKeyResult = validateSpendingPublicKey(spendingPublicKey)
        if (!pubKeyResult.valid) {
          res.status(400).json({ error: pubKeyResult.error })
          return
        }

        // Verify secp256k1 signature proves ownership of spending key
        if (!config.IS_TEST_MODE) {
          const messageHash = computeRegistrationMessageHash(
            normalizedTag,
            spendingPublicKey,
            l2Address,
            viewingKeyNodeXpriv,
          )
          const sigResult = verifyRegistrationSignature(stealthSignature, messageHash, spendingPublicKey)
          if (!sigResult.valid) {
            res.status(401).json({ error: `Invalid stealth signature: ${sigResult.error}` })
            return
          }
        }

        console.log(`[registerTag] ✅ Stealth keys verified for ${normalizedTag}`)
      }

      // ── Register ──────────────────────────────────────────────────────

      try {
        await userStore.register(normalizedTag, l2Address, grumpkinPublicKey, {
          spendingPublicKey: spendingPublicKey || undefined,
          viewingKeyNodeXpriv: viewingKeyNodeXpriv || undefined,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (message === "account already has a tag" || message === "tag already taken") {
          res.status(409).json({ error: message })
          return
        }
        throw err
      }

      res.status(201).json({ tag: normalizedTag, l2Address })
    } catch (err) {
      console.error("[POST /register-tag] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
