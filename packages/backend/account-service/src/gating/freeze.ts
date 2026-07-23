/**
 * Emergency freeze kill-switch (plan §4.7, R10). When `FREEZE=true`, every
 * mutating handler returns 503 with no restart — the first response to a suspected
 * signer compromise, faster than key surgery. GET/HEAD/OPTIONS pass through so
 * health, info, and CORS preflight stay live during an incident.
 */

import type { RequestHandler } from "express"

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

export function freezeGate(frozen: boolean): RequestHandler {
  return (req, res, next) => {
    if (frozen && MUTATING_METHODS.has(req.method)) {
      res.status(503).json({ error: "service frozen" })
      return
    }
    next()
  }
}
