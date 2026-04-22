import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
/**
 * Express middleware factory that validates request data against a Zod schema.
 *
 * On success the validated (and transformed) data replaces the original
 * source so downstream handlers receive clean, typed input.
 *
 * On failure a 400 response is sent with a structured error body:
 *   { error: "Validation failed", details: [{ field, message }, ...] }
 *
 * @param schema - Zod schema to validate against
 * @param source - "body" (default) or "params"
 */
export declare function validateRequest<T extends z.ZodTypeAny>(schema: T, source?: "body" | "params"): (req: Request, res: Response, next: NextFunction) => Promise<void>;
//# sourceMappingURL=middleware.d.ts.map