/**
 * L2 Address Resolution Endpoint
 *
 * GET /resolve-l2/:tag — resolves a tag to its L2 address.
 * Returns 404 for unknown tags, 410 for retired tags.
 */

import { Router, type Request, type Response } from "express"

import type { UserStore } from "../stores/UserStore.js"
import { normalizeTag } from "../utils/normalizeTag.js"

// ── Route Handler ───────────────────────────────────────────────────────────

export function createResolveL2Router(userStore: UserStore): Router {
  const router = Router()

  router.get("/:tag", (req: Request, res: Response) => {
    try {
      const normalized = normalizeTag(req.params.tag as string)
      const record = userStore.getByTag(normalized)

      if (!record) {
        res.status(404).json({ error: "tag not found" })
        return
      }

      if (record.status === "retired") {
        res.status(410).json({ error: "tag retired", successor: record.successor })
        return
      }

      res.json({ l2Address: record.l2Address })
    } catch (err) {
      console.error("[GET /resolve-l2/:tag] error:", err)
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
