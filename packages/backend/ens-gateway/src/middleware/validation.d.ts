import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
/**
 * Middleware factory for validating request data with Zod schemas
 * @param schema - Zod schema to validate against
 * @param source - Where to get data from ('body' or 'params')
 */
export declare function validateRequest<T extends z.ZodTypeAny>(schema: T, source?: "body" | "params"): (req: Request, res: Response, next: NextFunction) => Promise<void>;
//# sourceMappingURL=validation.d.ts.map