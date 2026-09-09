import type { NextFunction, Request, Response } from "express"
import { z, ZodError } from "zod"

/** Validate request body/params/query against a Zod schema. */
export function validateRequest<T extends z.ZodTypeAny>(
  schema: T,
  source: "body" | "params" | "query" = "body",
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = source === "body" ? req.body : source === "params" ? req.params : req.query
      const validated = await schema.parseAsync(data)
      if (source === "body") req.body = validated
      else if (source === "params") req.params = validated as any
      // Validated query lands in res.locals — req.query is read-only under express 5.
      else res.locals.query = validated
      next()
    } catch (error) {
      if (error instanceof ZodError) {
        res.status(400).json({
          error: "Validation failed",
          details: error.issues.map((e: z.ZodIssue) => ({
            field: e.path.join("."),
            message: e.message,
          })),
        })
      } else {
        console.error("Validation middleware error:", error)
        res.status(500).json({ error: "Internal validation error" })
      }
    }
  }
}
