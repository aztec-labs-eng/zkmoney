
import { createHash, timingSafeEqual } from "node:crypto"
import type { NextFunction, Request, Response } from "express"

export function resolveMetricsKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.METRICS_KEY
  if (!key || key === "REPLACE" || key.length < 32) {
    throw new Error(
      "METRICS_KEY is required, must not be the seeding sentinel, and must be at least 32 chars",
    )
  }
  return key
}

export function requireMetricsKey(key: string) {
  const expected = createHash("sha256").update(key).digest()
  return (req: Request, res: Response, next: NextFunction) => {
    const presented = createHash("sha256")
      .update(req.get("x-metrics-key") ?? "")
      .digest()
    if (!timingSafeEqual(presented, expected)) {
      console.warn(`[metrics-key] 401 ${req.method} ${req.path}: ${req.get("x-metrics-key") ? "key mismatch" : "no key"}`)
      res.status(401).json({ error: "unauthorized" })
      return
    }
    next()
  }
}
