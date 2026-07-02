/**
 * Android fee-sponsorship enrollment gate.
 *
 * POST /verify-token — body:
 *   { token, certificateChain: [b64 DER leaf..root], clientDataHash: b64 32B, signature: b64 64B }
 *
 * Decrypts the Play Integrity token server-side, verifies Google's JWS,
 * binds it to the client's key-attestation signature via the nonce, checks
 * Play verdicts, and validates the Key Attestation certificate chain
 * (linkage, hardware-attestation leaf, pinned Google root, revocation).
 */

import { Router, type Request, type Response } from "express"
import {
  decryptPlayIntegrityToken,
  nonceMatches,
  evaluateVerdicts,
  verifyCertificateChain,
  verifyLeafCertificate,
  findRevokedCertificate,
  isPinnedGoogleRoot,
} from "../attestation/index.js"

const DEFAULT_PACKAGE_NAME = "xyz.obsidion.mobile"

function decodeBase64(value: string): Uint8Array | null {
  const bytes = Buffer.from(value, "base64")
  // Reject strings that silently decode to garbage.
  if (bytes.length === 0 && value.length > 0) return null
  return Uint8Array.from(bytes)
}

export function createAndroidAttestationRouter(): Router {
  const router = Router()

  router.post("/verify-token", async (req: Request, res: Response) => {
    try {
      const { token, certificateChain, clientDataHash, signature } = req.body ?? {}

      if (typeof token !== "string" || token.length === 0) {
        res.status(400).json({ error: "invalid_request", detail: "token is required" })
        return
      }
      if (
        !Array.isArray(certificateChain) ||
        certificateChain.length < 2 ||
        !certificateChain.every((c) => typeof c === "string" && c.length > 0)
      ) {
        res.status(400).json({
          error: "invalid_request",
          detail: "certificateChain must be an array of at least 2 base64 DER certificates",
        })
        return
      }
      const clientDataHashBytes =
        typeof clientDataHash === "string" ? decodeBase64(clientDataHash) : null
      if (!clientDataHashBytes || clientDataHashBytes.length !== 32) {
        res
          .status(400)
          .json({ error: "invalid_request", detail: "clientDataHash must be 32 base64 bytes" })
        return
      }
      const signatureBytes = typeof signature === "string" ? decodeBase64(signature) : null
      if (!signatureBytes || signatureBytes.length !== 64) {
        res
          .status(400)
          .json({ error: "invalid_request", detail: "signature must be 64 base64 bytes (r||s)" })
        return
      }

      const encryptionKey = process.env.PLAY_INTEGRITY_ENCRYPTION_KEY
      const signingKey = process.env.PLAY_INTEGRITY_SIGNING_KEY
      if (!encryptionKey || !signingKey) {
        res.status(500).json({
          error: "server_misconfigured",
          detail: "PLAY_INTEGRITY_ENCRYPTION_KEY / PLAY_INTEGRITY_SIGNING_KEY not set",
        })
        return
      }

      let payload
      try {
        payload = decryptPlayIntegrityToken(token, encryptionKey, signingKey)
      } catch (err) {
        res.status(400).json({
          error: "invalid_token",
          detail: err instanceof Error ? err.message : String(err),
        })
        return
      }

      if (!nonceMatches(payload, clientDataHashBytes, signatureBytes)) {
        res.status(403).json({
          error: "nonce_mismatch",
          detail: "token nonce does not bind clientDataHash and signature",
        })
        return
      }

      const packageName = process.env.ANDROID_PACKAGE_NAME || DEFAULT_PACKAGE_NAME
      const allowDev = process.env.PLAY_INTEGRITY_ALLOW_DEV === "true"
      const verdict = evaluateVerdicts(payload, packageName, allowDev)
      if (!verdict.ok) {
        res.status(403).json({ error: "verdict_rejected", detail: verdict.detail })
        return
      }

      const chain = certificateChain.map((c: string) => Uint8Array.from(Buffer.from(c, "base64")))

      if (!verifyLeafCertificate(chain[0])) {
        res.status(403).json({
          error: "leaf_certificate_invalid",
          detail: "leaf is missing the Key Attestation extension (hardware attestation required)",
        })
        return
      }

      if (!isPinnedGoogleRoot(chain[chain.length - 1])) {
        res.status(403).json({
          error: "untrusted_root",
          detail: "chain does not terminate at a known Google Hardware Attestation Root",
        })
        return
      }

      try {
        await verifyCertificateChain(chain)
      } catch (err) {
        res.status(403).json({
          error: "certificate_chain_invalid",
          detail: err instanceof Error ? err.message : String(err),
        })
        return
      }

      if (process.env.SKIP_REVOCATION_CHECK !== "true") {
        const revoked = await findRevokedCertificate(chain)
        if (revoked) {
          res.status(403).json({
            error: "certificate_revoked",
            detail: `serial ${revoked.serialNumber}: ${revoked.status ?? ""} ${
              revoked.reason ?? ""
            }`.trim(),
          })
          return
        }
      }

      res.json({
        ok: true,
        verdict: {
          appRecognition: verdict.appRecognition,
          deviceRecognition: verdict.deviceRecognition,
          packageName: verdict.packageName,
          environment: verdict.environment,
        },
      })
    } catch (err) {
      console.error("[POST /attestation/android/verify-token] error:", err)
      res.status(500).json({
        error: "internal_error",
        detail: err instanceof Error ? err.message : String(err),
      })
    }
  })

  return router
}
