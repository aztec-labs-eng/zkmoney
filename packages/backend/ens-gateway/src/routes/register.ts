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
import type { IUserStore } from "../stores/IUserStore.js"
import {
  computeRegistrationMessageHash,
  type RegistrationInput,
  validateSpendingPublicKey,
  validateUsername,
  validateViewingKeyNodeXpriv,
  verifyRegistrationSignature,
} from "../utils/register.js"

// ── Route Handler ──────────────────────────────────────────────────────────────

export function createRegisterRouter(userStore: IUserStore): Router {
  const router = Router()

  router.post("/", async (req: Request, res: Response) => {
    try {
      const { username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature, taggingPublicKey, rollupId } =
        req.body as Partial<RegistrationInput & { taggingPublicKey: string; rollupId: string }>

      // ── Validate required fields ──────────────────────────────────────────

      if (!username || !spendingPublicKey || !l2Address || !viewingKeyNodeXpriv || !signature || !taggingPublicKey || !rollupId) {
        res.status(400).json({
          error:
            "Missing required fields: username, spendingPublicKey, l2Address, viewingKeyNodeXpriv, signature, taggingPublicKey, rollupId",
        })
        return
      }

      // ── Validate username ─────────────────────────────────────────────────

      const usernameResult = validateUsername(username)
      if ("error" in usernameResult) {
        res.status(400).json({ error: usernameResult.error })
        return
      }
      const normalizedUsername = usernameResult.username

      if (await userStore.hasTag(normalizedUsername)) {
        res.status(409).json({ error: `Username "${normalizedUsername}" is already taken` })
        return
      }

      // ── Validate spending public key ──────────────────────────────────────

      const pubKeyResult = validateSpendingPublicKey(spendingPublicKey)
      if (!pubKeyResult.valid) {
        res.status(400).json({ error: pubKeyResult.error })
        return
      }

      // ── Validate viewing key node ─────────────────────────────────────────

      const xprivResult = validateViewingKeyNodeXpriv(viewingKeyNodeXpriv)
      if (!xprivResult.valid) {
        res.status(400).json({ error: xprivResult.error })
        return
      }

      // ── Verify signature ──────────────────────────────────────────────────

      const messageHash = computeRegistrationMessageHash(
        normalizedUsername,
        spendingPublicKey,
        l2Address,
        viewingKeyNodeXpriv,
      )

      try {
        const sigResult = verifyRegistrationSignature(signature, messageHash, spendingPublicKey)
        if (!sigResult.valid) {
          res.status(401).json({ error: sigResult.error })
          return
        }
      } catch (err) {
        res
          .status(400)
          .json({ error: `Invalid signature: ${err instanceof Error ? err.message : String(err)}` })
        return
      }

      // ── Register ──────────────────────────────────────────────────────────

      await userStore.register(
        normalizedUsername,
        taggingPublicKey,
        l2Address,
        rollupId,
        {
          spendingPublicKey,
          viewingKeyNodeXpriv,
        },
      )

      res.json({
        username: normalizedUsername,
        spendingPublicKey,
        l2Address,
        rollupId,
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
