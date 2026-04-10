/**
 * Tag Registration Endpoint
 *
 * POST /register-tag — registers a tag (username) mapped to a user identity.
 *
 * Auth: Schnorr signature over (tag, l2Address, taggingPublicKey).
 * Optional: App Attest assertion when enabled and not in test mode.
 */

import { Router, type Request, type Response } from "express"
import { Point } from "@aztec/foundation/curves/grumpkin"

import type { IUserStore } from "../stores/IUserStore.js"
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js"
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js"
import type { GatewayConfig } from "../utils/config.js"
import { normalizeTag, validateTag } from "../utils/normalizeTag.js"
import {
  computeRegisterMessage,
  verifyTagSignature,
  SchnorrSignature,
} from "../utils/schnorrAuth.js"
import { StealthAddressService } from "../services/StealthAddressService.js"

// ── Validation helpers ──────────────────────────────────────────────────────

const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/
const HEX_PREFIX_REGEX = /^0x[0-9a-fA-F]+$/

// ── Route Handler ───────────────────────────────────────────────────────────

export function createRegisterTagRouter(
  userStore: IUserStore,
  appAttestVerifier: AppAttestVerifier,
  appAttestStore: PgAppAttestStore,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.post("/", async (req: Request, res: Response) => {
    try {
      const {
        tag, l2Address, taggingPublicKey, rollupId, signature,
        attestAssertion, keyId,
        spendingPublicKey, viewingKeyNodeXpriv, refundBasePublicKey, stealthSignature,
      } = req.body as Partial<{
        tag: string
        l2Address: string
        taggingPublicKey: string
        rollupId: string
        signature: string
        attestAssertion: string
        keyId: string
        spendingPublicKey: string
        viewingKeyNodeXpriv: string
        refundBasePublicKey: string
        stealthSignature: string
      }>

      // ── Validate required fields ──────────────────────────────────────

      console.log(`[register-tag] Request: tag="${tag}" l2Address="${l2Address}" rollupId="${rollupId}" hasSpendingKey=${!!spendingPublicKey} hasViewingKey=${!!viewingKeyNodeXpriv}`)
      if (!tag || !l2Address || !taggingPublicKey || !rollupId || !signature) {
        res.status(400).json({
          error: "Missing required fields: tag, l2Address, taggingPublicKey, rollupId, signature",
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

      // ── Validate taggingPublicKey format ──────────────────────────────

      if (!HEX_PREFIX_REGEX.test(taggingPublicKey)) {
        res.status(400).json({
          error: "Invalid taggingPublicKey: must be 0x-prefixed hex string",
        })
        return
      }

      // ── Reconstruct auth message and verify signature ─────────────────

      if (!config.IS_TEST_MODE) {
        const msg = computeRegisterMessage(normalizedTag, l2Address, taggingPublicKey)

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
          pubKey = Point.fromString(taggingPublicKey)
        } catch (err) {
          res.status(400).json({
            error: `Invalid taggingPublicKey: ${err instanceof Error ? err.message : String(err)}`,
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
        // Check if this user already exists and has attested device keys
        const existingOwner = await userStore.getByOwner(l2Address)
        const accountAttested = existingOwner
          ? await appAttestStore.hasUser(existingOwner.userId)
          : false
        if (accountAttested) {
          if (!attestAssertion || !keyId) {
            res.status(400).json({ error: "App Attest assertion required for attested accounts" })
            return
          }
          const attestMsg = computeRegisterMessage(normalizedTag, l2Address, taggingPublicKey)
          const attestValid = await appAttestVerifier.verifyAssertion(
            attestAssertion,
            attestMsg.toString("hex"),
            keyId,
          )
          if (!attestValid) {
            res.status(401).json({ error: "Invalid App Attest assertion" })
            return
          }
          console.log("[registerTag] App Attest assertion verified for keyId:", keyId)
        }
      }

      // ── Verify stealth keys if provided ────────────────────────────────

      if (spendingPublicKey && viewingKeyNodeXpriv) {
        const stealthResult = StealthAddressService.validateStealthKeys(
          {
            normalizedTag,
            l2Address,
            spendingPublicKey,
            viewingKeyNodeXpriv,
            refundBasePublicKey,
            stealthSignature,
          },
          config.IS_TEST_MODE,
        )
        if (!stealthResult.ok) {
          res.status(stealthResult.status).json({ error: stealthResult.error })
          return
        }
      }

      // ── Register ──────────────────────────────────────────────────────

      try {
        await userStore.register(normalizedTag, taggingPublicKey, l2Address, rollupId, {
          spendingPublicKey: spendingPublicKey || undefined,
          viewingKeyNodeXpriv: viewingKeyNodeXpriv || undefined,
          refundBasePublicKey: refundBasePublicKey || undefined,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (message === "account already has a tag" || message === "tag already taken") {
          res.status(409).json({ error: message })
          return
        }
        throw err
      }

      res.status(201).json({ tag: normalizedTag, l2Address, rollupId })
    } catch (err) {
      console.error("[POST /register-tag] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
