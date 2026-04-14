/**
 * App Attest key attestation
 *
 * POST / — body: { keyId, attestation, l2Address, taggingPublicKey }
 *
 * Registers an Apple App Attest device key, anchored on the taggingPublicKey
 * (immutable identity). No user record is required — attestation can happen
 * before tag registration.
 *
 * The clientDataHash binds (l2Address, taggingPublicKey) together so the
 * Apple attestation itself proves the identity binding — no separate
 * signature is needed.
 */

import { createHash } from "node:crypto"
import { Router, type Request, type Response } from "express"

import type { AppAttestVerifier } from "../services/AppAttestVerifier.js"
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js"
import type { GatewayConfig } from "../utils/config.js"
import { validateRequest } from "../middleware/validation.js"
import { attestKeySchema, type AttestKeyRequest } from "../validation/attestKeySchema.js"

export function createAttestKeyRouter(
  appAttestVerifier: AppAttestVerifier,
  appAttestStore: PgAppAttestStore,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.post(
    "/",
    validateRequest(attestKeySchema, "body"),
    async (req: Request, res: Response) => {
      try {
        const { keyId, attestation, l2Address, taggingPublicKey } = req.body as AttestKeyRequest

        console.log("[attest-key] Request received:", {
          keyId: keyId.slice(0, 20) + "...",
          l2Address,
          taggingPublicKey: taggingPublicKey.slice(0, 20) + "...",
          attestationLength: attestation.length,
          isTestMode: config.IS_TEST_MODE,
        })

        const clientDataHash = createHash("sha256")
          .update(`${l2Address}:${taggingPublicKey}`, "utf-8")
          .digest("hex")
        console.log("[attest-key] clientDataHash (hex):", clientDataHash)

        if (config.IS_TEST_MODE) {
          await appAttestStore.register(keyId, "04" + "00".repeat(64), taggingPublicKey)
          console.log(
            "[attest-key] Test key registered for taggingPublicKey:",
            taggingPublicKey,
            "keyId:",
            keyId,
          )
          res.status(201).json({ keyId })
          return
        }

        const result = await appAttestVerifier.verifyAttestation(attestation, clientDataHash, keyId)
        if (!result) {
          res.status(401).json({ error: "Attestation verification failed" })
          return
        }

        await appAttestStore.register(keyId, result.publicKey, taggingPublicKey)
        console.log(
          "[attest-key] Key registered for taggingPublicKey:",
          taggingPublicKey,
          "keyId:",
          keyId,
        )
        res.status(201).json({ keyId })
      } catch (err) {
        console.error("[POST /attest-key] error:", err)
        res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return router
}
