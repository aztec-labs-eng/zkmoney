/**
 * Tag Lookup Endpoint
 *
 * GET /lookup/:tag — checks if a tag exists and returns its status.
 * Used by the mobile client to check tag availability and detect retired tags.
 *
 * The tag param is normalized (lowercased, @ prefix and .zk.money suffix stripped)
 * and validated via Zod middleware before reaching the handler.
 *
 * TODO: Tag-based lookups are fragile because tags are mutable. See
 * docs/improvements.md for the planned userId-based lookup approach.
 */

import { Router, type Request, type Response } from "express"

import type { IUserStore } from "../stores/IUserStore.js"
import { validateRequest } from "../middleware/validation.js"
import { lookupTagParamsSchema, type LookupTagParams } from "../validation/lookupTagSchema.js"

// ── Route Handler ───────────────────────────────────────────────────────────

export function createLookupTagRouter(userStore: IUserStore): Router {
  const router = Router()

  router.get(
    "/:tag",
    validateRequest(lookupTagParamsSchema, "params"),
    async (req: Request<LookupTagParams>, res: Response) => {
      try {
        const { tag } = req.params
        const record = await userStore.getTagStatus(tag)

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
    },
  )

  return router
}
