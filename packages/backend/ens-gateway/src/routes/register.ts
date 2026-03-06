/**
 * User Registration Endpoint
 *
 * POST /register — maps a username to a stealth spending public key and L2 address.
 *
 * Validation:
 * - Username: alphanumeric + hyphens, lowercase, 3-32 chars, not already taken
 * - Public key: valid compressed secp256k1 point (starts with 02 or 03, 33 bytes)
 * - Signature: user signs a message with their spending private key; gateway verifies
 *   by recovering the public key from the signature
 */

import { Router, type Request, type Response } from "express"
import { secp256k1 } from "@noble/curves/secp256k1"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils"
import { HDKey } from "@scure/bip32"

import UserStore from "../stores/UserStore.js"
import { sha256 } from "@noble/hashes/sha2.js"

const USERNAME_REGEX = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/

// TODO: There is gonna have to be some thought put in place to prevent this endpoint from being abused.
// Maybe need an app attest signature too.

export function createRegisterRouter(): Router {
  const router = Router()

  router.post("/", async (req: Request, res: Response) => {
    try {
      const { username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature } =
        req.body as {
          username?: string
          spendingPublicKey?: string
          l2Address?: string
          viewingKeyNodeXpriv?: string
          signature?: string
        }

      // ── Validate fields ─────────────────────────────────────────────────────

      if (!username || !spendingPublicKey || !l2Address || !viewingKeyNodeXpriv || !signature) {
        res.status(400).json({
          error:
            "Missing required fields: username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature",
        })
        return
      }

      // Username validation
      const normalizedUsername = username.toLowerCase()
      if (!USERNAME_REGEX.test(normalizedUsername)) {
        res.status(400).json({
          error:
            "Invalid username. Must be 3-32 chars, lowercase alphanumeric + hyphens, cannot start/end with hyphen.",
        })
        return
      }

      if (UserStore.hasUser(normalizedUsername)) {
        res.status(409).json({ error: `Username "${normalizedUsername}" is already taken` })
        return
      }

      // Public key validation: compressed secp256k1 (33 bytes, starts with 02 or 03)
      const pubKeyHex = spendingPublicKey.startsWith("0x")
        ? spendingPublicKey.slice(2)
        : spendingPublicKey
      if (pubKeyHex.length !== 66) {
        res
          .status(400)
          .json({ error: "Invalid spending public key: must be 33 bytes (66 hex chars)" })
        return
      }
      if (!pubKeyHex.startsWith("02") && !pubKeyHex.startsWith("03")) {
        res
          .status(400)
          .json({ error: "Invalid spending public key: must start with 02 or 03 (compressed)" })
        return
      }

      // Verify the public key is a valid point
      try {
        const pubKeyBytes = hexToBytes(pubKeyHex)
        secp256k1.Point.fromHex(pubKeyBytes)
      } catch {
        res.status(400).json({ error: "Invalid spending public key: not a valid secp256k1 point" })
        return
      }

      // Viewing key node validation: must be a valid xpriv
      try {
        HDKey.fromExtendedKey(viewingKeyNodeXpriv)
      } catch {
        res
          .status(400)
          .json({ error: "Invalid viewingKeyNodeXpriv: not a valid extended private key" })
        return
      }

      // ── Verify signature ────────────────────────────────────────────────────

      // Message: sha256("OBSIDION_ENS_REGISTER:" || username || spendingPublicKey || l2Address || viewingKeyNodeXpriv)
      const messagePreimage = new TextEncoder().encode(
        `OBSIDION_ENS_REGISTER:${normalizedUsername}${spendingPublicKey}${l2Address}${viewingKeyNodeXpriv}`,
      )
      const messageHash = sha256(messagePreimage)

      try {
        const sigHex = signature.startsWith("0x") ? signature.slice(2) : signature
        const sigBytes = hexToBytes(sigHex)

        // secp256k1 signature is 64 bytes (r || s) with recovery byte
        if (sigBytes.length !== 65) {
          res
            .status(400)
            .json({ error: "Invalid signature length: expected 65 bytes (r || s || v)" })
          return
        }

        // Extract r, s, recovery from signature
        const r = sigBytes.slice(0, 32)
        const s = sigBytes.slice(32, 64)
        const recovery = sigBytes[64]

        const sig = new secp256k1.Signature(
          BigInt(`0x${bytesToHex(r)}`),
          BigInt(`0x${bytesToHex(s)}`),
        ).addRecoveryBit(recovery)

        // Recover public key from signature
        // const recoveredPoint = sig.recoverPublicKey(messageHash)
        // const recoveredPubKey = `0x${recoveredPoint.toHex(true)}`

        // Recover public key from signature (standalone API; sig.recoverPublicKey is deprecated).
        // secp256k1 is typed as CurveFnWithCreate in @noble/curves 1.9.x but has recoverPublicKey at runtime.
        // This is a ballache mate
        const recoveredPubKeyBytes = (
          secp256k1 as unknown as {
            recoverPublicKey(
              signature: Uint8Array,
              message: Uint8Array,
              opts?: { prehash?: boolean },
            ): Uint8Array
          }
        ).recoverPublicKey(sig.toBytes("recovered"), messageHash, { prehash: false })
        const recoveredPubKey = `0x${bytesToHex(recoveredPubKeyBytes)}`

        if (recoveredPubKey.toLowerCase() !== (spendingPublicKey as string).toLowerCase()) {
          res.status(401).json({ error: "Signature does not match spending public key" })
          return
        }
      } catch (err) {
        res
          .status(400)
          .json({ error: `Invalid signature: ${err instanceof Error ? err.message : String(err)}` })
        return
      }

      // ── Register ────────────────────────────────────────────────────────────

      UserStore.register(
        normalizedUsername,
        spendingPublicKey as `0x${string}`,
        l2Address as `0x${string}`,
        viewingKeyNodeXpriv,
      )

      res.json({
        username: normalizedUsername,
        spendingPublicKey,
        l2Address,
        viewingKeyNodeXpriv,
        message: `User "${normalizedUsername}" registered successfully`,
      })
    } catch (err) {
      console.error("[POST /register] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
