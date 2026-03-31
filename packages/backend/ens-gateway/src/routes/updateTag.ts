/**
 * Tag Update Endpoint
 *
 * PUT /update-tag — renames a tag. The old tag is retired with a successor pointer.
 * Auth: Schnorr signature over (oldTag, newTag, l2Address) using the owner's key.
 */

import { Router, type Request, type Response } from "express"
import { Point } from "@aztec/foundation/curves/grumpkin"

import type { UserStore } from "../stores/UserStore.js"
import { normalizeTag, validateTag } from "../utils/normalizeTag.js"
import {
  computeUpdateMessage,
  verifyTagSignature,
  SchnorrSignature,
} from "../utils/schnorrAuth.js"

// ── Validation helpers ──────────────────────────────────────────────────────

const L2_ADDRESS_REGEX = /^0x[0-9a-fA-F]{64}$/

// ── Route Handler ───────────────────────────────────────────────────────────

export function createUpdateTagRouter(userStore: UserStore): Router {
  const router = Router()

  router.put("/", async (req: Request, res: Response) => {
    try {
      const { oldTag, newTag, l2Address, signature } = req.body as Partial<{
        oldTag: string
        newTag: string
        l2Address: string
        signature: string
      }>

      // ── Validate required fields ──────────────────────────────────────

      if (!oldTag || !newTag || !l2Address || !signature) {
        res.status(400).json({
          error: "Missing required fields: oldTag, newTag, l2Address, signature",
        })
        return
      }

      // ── Normalize and validate both tags ──────────────────────────────

      const normalizedOldTag = normalizeTag(oldTag)
      const oldTagValidation = validateTag(normalizedOldTag)
      if (!oldTagValidation.valid) {
        res.status(400).json({ error: `Invalid oldTag: ${oldTagValidation.error}` })
        return
      }

      const normalizedNewTag = normalizeTag(newTag)
      const newTagValidation = validateTag(normalizedNewTag)
      if (!newTagValidation.valid) {
        res.status(400).json({ error: `Invalid newTag: ${newTagValidation.error}` })
        return
      }

      // ── Validate l2Address format ─────────────────────────────────────

      if (!L2_ADDRESS_REGEX.test(l2Address)) {
        res.status(400).json({
          error: "Invalid l2Address: must be 0x-prefixed, 66 character hex string",
        })
        return
      }

      // ── Look up owner ─────────────────────────────────────────────────

      const owner = userStore.getByOwner(l2Address)
      if (!owner) {
        res.status(404).json({ error: "No tag found for this account" })
        return
      }

      // ── Reconstruct auth message and verify signature ─────────────────

      const msg = computeUpdateMessage(normalizedOldTag, normalizedNewTag, l2Address)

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
        pubKey = Point.fromString(owner.grumpkinPublicKey)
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

      // ── Update ────────────────────────────────────────────────────────

      try {
        await userStore.updateTag(normalizedOldTag, normalizedNewTag, l2Address)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        if (
          message === "tag does not belong to this account" ||
          message === "edit limit reached"
        ) {
          res.status(403).json({ error: message })
          return
        }
        if (message === "tag already taken") {
          res.status(409).json({ error: message })
          return
        }
        throw err
      }

      res.json({ oldTag: normalizedOldTag, newTag: normalizedNewTag })
    } catch (err) {
      console.error("[PUT /update-tag] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
