/**
 * Tag Lookup Endpoint
 *
 * GET /lookup/:tag — checks if a tag exists and returns its status.
 * Does not reveal the L2 address (use /resolve-l2 for that).
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import { normalizeTag } from "../utils/normalizeTag.js"

// ── Route Handler ───────────────────────────────────────────────────────────

export function createLookupTagRouter(userStore: IUserStore): Router {
  const router = Router()

  router.get("/:tag", async (req: Request, res: Response) => {
    try {
      const normalized = normalizeTag(req.params.tag as string)
      const record = await userStore.getTagStatus(normalized)

      if (!record) {
        res.json({ exists: false, status: "not_found" })
        return
      }

      if (record.status === "retired") {
        res.json({ exists: true, status: "retired", successor: record.successor })
        return
      }

      res.json({ exists: true, status: "active" })
    } catch (err) {
      console.error("[GET /lookup/:tag] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
