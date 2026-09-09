/**
 * The bearer gate in front of proving.
 *
 * Not a privacy control — the caller already holds the message it is asking about. It is a cost
 * control: one request here is seconds of CPU, and an open endpoint is a machine somebody else
 * gets to spend.
 */

import { timingSafeEqual } from "node:crypto"
import type { NextFunction, Request, RequestHandler, Response } from "express"

const equal = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function bearerGate(token: string, disabled = false): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (disabled) {
      next()
      return
    }
    const presented = req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? ""
    if (!token || !equal(presented, token)) {
      res.status(401).json({ error: "unauthorized", reason: "bad_token" })
      return
    }
    next()
  }
}
