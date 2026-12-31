/**
 * Terminal error handler. Express's default one renders err.stack as HTML unless NODE_ENV is
 * "production", and the body parser runs before the metrics-key gate, so without this any caller
 * could read server paths and package versions from a malformed body.
 */

import type { NextFunction, Request, Response } from "express"

export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err)
    return
  }
  const { status, statusCode, type } = (err ?? {}) as Record<string, unknown>
  const code = status ?? statusCode
  if (typeof code === "number" && code >= 400 && code < 500) {
    // The parser's type (entity.parse.failed, entity.too.large, ...), never its message: V8 quotes
    // the body in JSON syntax errors.
    console.warn(`[http] ${code} ${req.method} ${req.path}: ${String(type ?? "client error")}`)
    res.status(code).json({ error: "bad request" })
    return
  }
  console.error(`[http] 500 ${req.method} ${req.path}:`, err)
  res.status(500).json({ error: "internal error" })
}
