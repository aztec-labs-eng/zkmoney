/**
 * App Attest key attestation
 *
 * POST / — body: { keyId, attestation, l2Address }
 */

import { createHash } from "node:crypto"
import { Router, type Request, type Response } from "express"

import type { AppAttestVerifier } from "../services/AppAttestVerifier.js"
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js"
import type { IUserStore } from "../stores/IUserStore.js"
import type { GatewayConfig } from "../utils/config.js"

export function createAttestKeyRouter(
  userStore: IUserStore,
  appAttestVerifier: AppAttestVerifier,
  appAttestStore: PgAppAttestStore,
  config: GatewayConfig,
): Router {
  const router = Router()

  router.post("/", async (req: Request, res: Response) => {
    try {
      const { keyId, attestation, l2Address } = req.body as Partial<{
        keyId: string
        attestation: string
        l2Address: string
      }>

      if (!keyId || !attestation || !l2Address) {
        res.status(400).json({ error: "Missing required fields: keyId, attestation, l2Address" })
        return
      }

      const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/
      if (!L2_ADDRESS_REGEX.test(l2Address)) {
        res.status(400).json({ error: "Invalid l2Address: must be 0x-prefixed 32-byte hex" })
        return
      }

      const BASE64_REGEX = /^[A-Za-z0-9+/]+=*$/
      if (!BASE64_REGEX.test(keyId) || keyId.length > 256) {
        res.status(400).json({ error: "Invalid keyId: must be a base64 string" })
        return
      }

      if (!BASE64_REGEX.test(attestation) || attestation.length > 1_048_576) {
        res.status(400).json({ error: "Invalid attestation: must be a base64 string" })
        return
      }

      const owner = await userStore.getByOwner(l2Address)
      if (!owner) {
        res.status(404).json({ error: "User not found for this l2Address — register first" })
        return
      }

      const clientDataHash = createHash("sha256").update(l2Address, "utf-8").digest("hex")

      if (config.IS_TEST_MODE) {
        await appAttestStore.register(keyId, "04" + "00".repeat(64), owner.userId)
        console.log(
          "[attest-key] Test key registered for l2Address:",
          l2Address,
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

      await appAttestStore.register(keyId, result.publicKey, owner.userId)
      console.log("[attest-key] Key registered for l2Address:", l2Address, "keyId:", keyId)
      res.status(201).json({ keyId })
    } catch (err) {
      console.error("[POST /attest-key] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
