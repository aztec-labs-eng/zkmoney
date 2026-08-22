/**
 * Ingest gate: mutating routes require the x-metrics-key header the web wallet's /svc proxy stamps
 * server-side (web-wallet/ZKMONEY_METRICS_KEY — same value as this service's
 * zkmoney-api/METRICS_KEY). Kept out of app.ts so it tests without the app's workspace deps.
 */

import { createHash, timingSafeEqual } from "node:crypto"
import type { NextFunction, Request, Response } from "express"

/** Fail closed, as with the pepper: an absent or sentinel key would leave ingest open. */
export function resolveMetricsKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.METRICS_KEY
  if (!key || key === "REPLACE" || key.length < 32) {
    throw new Error(
      "METRICS_KEY is required, must not be the seeding sentinel, and must be at least 32 chars",
    )
  }
  return key
}

/** Comparing fixed-length digests keeps timingSafeEqual applicable to any presented length. */
export function requireMetricsKey(key: string) {
  const expected = createHash("sha256").update(key).digest()
  return (req: Request, res: Response, next: NextFunction) => {
    const presented = createHash("sha256")
      .update(req.get("x-metrics-key") ?? "")
      .digest()
    if (!timingSafeEqual(presented, expected)) {
      // "no key" = a caller that bypassed the svc proxy; "key mismatch" = a mis-seeded proxy key.
      // originalUrl: req.path is "/" for every mounted ingest router, so it named none of them.
      console.warn(
        `[metrics-key] 401 ${req.method} ${req.originalUrl}: ${req.get("x-metrics-key") ? "key mismatch" : "no key"}`,
      )
      res.status(401).json({ error: "unauthorized" })
      return
    }
    next()
  }
}
