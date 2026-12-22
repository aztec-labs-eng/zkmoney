import { Router, type RequestHandler } from "express"
import { HttpError, respondHttpError } from "../httpError.js"
import type { PgPastUserLinkStore } from "./PgPastUserLinkStore.js"

export function createPastUserLinksRouter(
  limiter: RequestHandler,
  store: PgPastUserLinkStore | undefined,
): Router {
  return Router().get("/eligibility/links", limiter, async (_req, res) => {
    try {
      if (!store) throw new HttpError(503, "past_user_links_unavailable")
      const { remaining, total } = await store.counts()
      res.set("Cache-Control", "public, max-age=30")
      res.json({ remaining, total })
    } catch (err) {
      respondHttpError(res, err, "domain/eligibility/links")
    }
  })
}
