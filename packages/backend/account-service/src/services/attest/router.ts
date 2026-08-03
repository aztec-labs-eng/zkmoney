/**
 * attestKey registration route (plan §4.1):
 *   POST /attest/key  - open (NOT assertion-gated); verifies an Apple App-Attest
 *                       attestation, then registers the device's P-256 key.
 *
 * The attestation itself is the proof of key possession, so this route binds its
 * own challenge (ATTEST_KEY_PREIMAGE) rather than a prior assertion. Middleware
 * order: rate-limit (by IP) -> validate -> handler. Registration is idempotent:
 * re-registering the same keyId rewrites the same pubkey (keyId == SHA256(pubkey)),
 * and the stored counter is left untouched.
 */

import { createHash } from "node:crypto"
import { Router } from "express"

import { validateRequest } from "../../middleware/validation.js"
import type { AccountServiceLimiters } from "../../gating/rateLimiting.js"
import type { AccountServiceConfig } from "../../config.js"
import { AttestKeySchema } from "./schema.js"

/** The attest challenge — service-namespaced, keyed by the keyId being registered. */
export const ATTEST_KEY_PREIMAGE = (keyId: string) => `OBSIDION_ACCT_AUTH_V1:ATTEST:${keyId}`

/** The route verifies the one-time attestation; it never checks assertions. */
export interface AttestationVerifier {
  verifyAttestation(
    attestation: string,
    clientDataHash: Buffer,
    keyId: string,
  ): Promise<{ publicKey: string } | null>
}

/** The route only registers a verified key. */
export interface AttestKeyRegistrar {
  register(keyId: string, publicKey: string): Promise<void>
}

export function createAttestRouter(
  verifier: AttestationVerifier,
  store: AttestKeyRegistrar,
  config: Pick<AccountServiceConfig, "IS_TEST_MODE">,
  limiters: Pick<AccountServiceLimiters, "openAttest">,
): Router {
  const router = Router()

  router.post(
    "/key",
    limiters.openAttest,
    validateRequest(AttestKeySchema),
    async (req, res) => {
      const { keyId, attestation } = req.body as { keyId: string; attestation: string }
      try {
        if (config.IS_TEST_MODE) {
          // Pass-through for the local harness — register a dummy key so onboarding
          // works without a real device attestation (mirrors the gate's testMode).
          await store.register(keyId, "04" + "00".repeat(64))
          res.status(201).json({ keyId })
          return
        }

        const clientDataHash = createHash("sha256").update(ATTEST_KEY_PREIMAGE(keyId)).digest()
        const result = await verifier.verifyAttestation(attestation, clientDataHash, keyId)
        if (!result) {
          res.status(401).json({ error: "attestation verification failed" })
          return
        }
        await store.register(keyId, result.publicKey)
        res.status(201).json({ keyId })
      } catch (err) {
        // Never echo err.message — a DB error after a verified attestation could
        // otherwise leak the Postgres DSN/topology.
        console.error("[attest/key] error:", err)
        res.status(500).json({ error: "internal error" })
      }
    },
  )

  return router
}
