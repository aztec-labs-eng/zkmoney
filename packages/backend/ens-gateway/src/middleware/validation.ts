import type { Request, Response, NextFunction } from "express"
import { z, ZodError } from "zod"

/**
 * Middleware factory for validating request data with Zod schemas
 * @param schema - Zod schema to validate against
 * @param source - Where to get data from ('body', 'params', or 'query')
 */
export function validateRequest<T extends z.ZodTypeAny>(
  schema: T,
  source: "body" | "params" | "query" = "body",
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // Get data from specified source
      const data =
        source === "body" ? req.body : source === "params" ? req.params : req.query

      // Validate and parse data
      const validatedData = await schema.parseAsync(data)

      // Replace original data with validated/transformed data
      if (source === "body") {
        req.body = validatedData
      } else if (source === "params") {
        req.params = validatedData as any
      } else {
        req.query = validatedData as any
      }

      next()
    } catch (error) {
      if (error instanceof ZodError) {
        // Format Zod validation errors for client
        const errors = error.issues.map((err: z.ZodIssue) => ({
          field: err.path.join("."),
          message: err.message,
        }))

        res.status(400).json({
          error: "Validation failed",
          details: errors,
        })
      } else {
        // Unexpected error
        console.error("Validation middleware error:", error)
        res.status(500).json({
          error: "Internal validation error",
        })
      }
    }
  }
}
