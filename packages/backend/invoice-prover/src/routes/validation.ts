import type { NextFunction, Request, Response } from "express"
import { z, ZodError } from "zod"

import { log } from "../logging.js"

/**
 * Validate a request body against a Zod schema.
 *
 * The failure response carries the path and the issue code and nothing else. A Zod message can
 * quote what it received, and what it received here is a fragment of somebody's mail — so the
 * message is dropped rather than trusted to stay value-free as schemas grow.
 */
export function validateBody<T extends z.ZodTypeAny>(schema: T) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      req.body = await schema.parseAsync(req.body)
      next()
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({
          error: "validation failed",
          reason: "invalid_request",
          details: error.issues.map((i: z.ZodIssue) => ({
            field: i.path.join("."),
            code: i.code,
          })),
        })
      } else {
        log("error", { label: "validation", kind: error instanceof Error ? error.name : "unknown" })
        res.status(500).json({ error: "internal error" })
      }
    }
  }
}
