import { Router } from "express"

import type { TermsDatesReader } from "../termsDates.js"

/**
 * The date at the top of each provider's terms page, by the page's URL, for the wallet to compare
 * with the date an account accepted. Public and ungated: the dates are on the pages themselves.
 */
export function createTermsRouter(reader: TermsDatesReader): Router {
  const router = Router()
  router.get("/", async (_req, res) => {
    try {
      const pages = await reader.current()
      res.set("cache-control", "public, max-age=600").json({ pages })
    } catch (err) {
      console.error("[terms] read failed:", err instanceof Error ? err.message : err)
      res.status(503).json({ error: "terms unavailable" })
    }
  })
  return router
}
