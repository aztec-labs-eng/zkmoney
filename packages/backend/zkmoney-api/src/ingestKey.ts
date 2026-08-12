/**
 * Shared-key gate for the ingest routes. The browser never carries the key — a static bundle can
 * hold no secret — so it posts same-origin to /svc/analytics and the wallet's edge middleware
 * attaches it. Reaching these tables therefore means passing through the wallet deployment.
 *
 * Opt-in: unset means off. Failing closed like the pepper would make seeding the key, rolling this
 * image, and deploying the wallet one ordered operation across two deploy paths, and a mis-ordered
 * one drops events silently.
 */

import { timingSafeEqual } from "node:crypto"
import type { RequestHandler } from "express"

export const INGEST_KEY_HEADER = "x-ingest-key"

/**
 * Unset, empty, or the SSM sentinel means off. Set-but-weak throws rather than degrading, or the
 * boot log claims a gate not worth having.
 */
export function resolveIngestKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.ANALYTICS_INGEST_KEY
  if (!key || key === "REPLACE") return undefined
  if (key.length < 32) {
    throw new Error(
      "ANALYTICS_INGEST_KEY is set but shorter than 32 chars — unset it or seed a real one",
    )
  }
  return key
}

export function requireIngestKey(key: string | undefined): RequestHandler {
  if (!key) return (_req, _res, next) => next()
  const expected = Buffer.from(key)
  return (req, res, next) => {
    const presented = Buffer.from(req.get(INGEST_KEY_HEADER) ?? "")
    // Length first: timingSafeEqual throws on unequal lengths.
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
      res.status(401).json({ error: "unauthorized" })
      return
    }
    next()
  }
}
