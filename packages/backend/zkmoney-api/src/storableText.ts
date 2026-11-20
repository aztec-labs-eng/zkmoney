import type { RequestHandler } from "express"

function holdsUnstorableText(body: unknown): boolean {
  const pending = [body]
  while (pending.length > 0) {
    const value = pending.pop()
    if (typeof value === "string" && (value.includes("\0") || !value.isWellFormed())) return true
    if (typeof value === "object" && value !== null) {
      for (const [key, child] of Object.entries(value)) pending.push(key, child)
    }
  }
  return false
}

export const requireStorableText: RequestHandler = (req, res, next) => {
  if (!holdsUnstorableText(req.body)) return next()
  console.warn(`[storable-text] 400 ${req.method} ${req.path}`)
  res.status(400).json({ error: "body text has a NUL character or a lone surrogate" })
}
