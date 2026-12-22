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
