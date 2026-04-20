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
import { XmtpAddressConflictError } from "../stores/IUserStore.js"
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js"
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js"
import type { GatewayConfig } from "../utils/config.js"
import {
  computeRegisterMessage,
  verifyTagSignature,
  SchnorrSignature,
} from "../utils/schnorrAuth.js"
import { StealthAddressService } from "../services/StealthAddressService.js"
import { validateRequest } from "../middleware/validation.js"
import { registerTagSchema, type RegisterTagRequest } from "../validation/registerTagSchema.js"

// TODO: Stealth address params should not be optional.

// ── Route Handler ───────────────────────────────────────────────────────────

export function createRegisterTagRouter(
  userStore: IUserStore,
  appAttestVerifier: AppAttestVerifier,
  appAttestStore: PgAppAttestStore,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.post(
    "/",
    validateRequest(registerTagSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const {
          tag: normalizedTag,
          l2Address,
          taggingPublicKey,
          rollupId,
          signature,
          attestAssertion,
          keyId,
          xmtpAddress,
          xmtpInboxId,
          spendingPublicKey,
          viewingKeyNodeXpriv,
          refundBasePublicKey,
          stealthSignature,
        } = req.body as RegisterTagRequest

        // ── Reconstruct auth message and verify signature ─────────────────

        if (!config.IS_TEST_MODE) {
          const msg = computeRegisterMessage(
            normalizedTag,
            l2Address,
            taggingPublicKey,
            xmtpAddress,
          )

          let sig: SchnorrSignature
          try {
            sig = SchnorrSignature.fromString(signature)
          } catch (err) {
            res.status(400).json({
              error: `Invalid signature format: ${
                err instanceof Error ? err.message : String(err)
              }`,
            })
            return
          }

          let pubKey: Point
          try {
            pubKey = Point.fromString(taggingPublicKey)
          } catch (err) {
            res.status(400).json({
              error: `Invalid taggingPublicKey: ${
                err instanceof Error ? err.message : String(err)
              }`,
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
          // Check if this tagging key has attested device keys
          const accountAttested = await appAttestStore.hasTaggingKey(taggingPublicKey)
          if (accountAttested) {
            if (!attestAssertion || !keyId) {
              res.status(400).json({ error: "App Attest assertion required for attested accounts" })
              return
            }
            const attestMsg = computeRegisterMessage(
              normalizedTag,
              l2Address,
              taggingPublicKey,
              xmtpAddress,
            )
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
            xmtpAddress,
            xmtpInboxId: xmtpInboxId || undefined,
            spendingPublicKey: spendingPublicKey || undefined,
            viewingKeyNodeXpriv: viewingKeyNodeXpriv || undefined,
            refundBasePublicKey: refundBasePublicKey || undefined,
          })
        } catch (err) {
          if (err instanceof XmtpAddressConflictError) {
            res.status(409).json({
              error: err.message,
              code: "XMTP_ADDRESS_OWNED_ELSEWHERE",
            })
            return
          }
          const message = err instanceof Error ? err.message : String(err)
          if (message === "tag already taken") {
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
    },
  )

  return router
}
