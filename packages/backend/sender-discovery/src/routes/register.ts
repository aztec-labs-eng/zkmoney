/**
 * POST /register — Device registration via App Attest
 *
 * Enrolls an Ed25519 public key bound to a sender's L2 address.
 * Server derives the challenge from the request fields (never trusts client-supplied hash).
 */

import { createHash } from "node:crypto"
import { Router } from "express"
import type { Request, Response } from "express"
import rateLimit from "express-rate-limit"
import { validateRequest } from "../middleware/validation.js"
import { registerDeviceSchema } from "../validation/schemas.js"
import type { AppAttestVerifier } from "../services/AppAttestVerifier.js"
import type { DeviceKeyStore } from "../stores/DeviceKeyStore.js"

export interface RegisterRouterOptions {
  rateLimit?: boolean
}

export function createRegisterRouter(
  appAttestVerifier: AppAttestVerifier,
  deviceKeyStore: DeviceKeyStore,
  options: RegisterRouterOptions = {},
): Router {
  const router = Router()

  const rateLimitMiddleware =
    options.rateLimit === false
      ? []
      : [
          rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 10,
            message: { error: "Too many registration requests" },
          }),
        ]

  router.post(
    "/register",
    ...rateLimitMiddleware,
    validateRequest(registerDeviceSchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { senderAddress, attestation, keyId, devicePublicKey } = req.body

        // Check if this attest keyId is already enrolled
        const alreadyEnrolled = await deviceKeyStore.hasAttestKeyId(keyId)
        if (alreadyEnrolled) {
          res.status(409).json({ error: "App Attest key already enrolled" })
          return
        }

        // Server derives the challenge — never trust client-supplied hash
        const challengePreimage = `OBSIDION_SENDER_DISCOVERY_V1:REGISTER:${senderAddress}:${devicePublicKey}`
        const clientDataHash = createHash("sha256")
          .update(Buffer.from(challengePreimage, "utf-8"))
          .digest("hex")

        // Verify App Attest attestation
        if (appAttestVerifier.isEnabled()) {
          const attestResult = await appAttestVerifier.verifyAttestation(
            attestation,
            clientDataHash,
            keyId,
          )
          if (!attestResult) {
            res.status(401).json({ error: "App Attest verification failed" })
            return
          }
        }

        // Enroll the device key
        const deviceKeyId = await deviceKeyStore.register(
          senderAddress,
          keyId,
          devicePublicKey,
        )

        res.status(201).json({ ok: true, deviceKeyId })
      } catch (err) {
        console.error("[POST /register] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
