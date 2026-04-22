import { ZodError } from "zod";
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
export function validateRequest(schema, source = "body") {
    return async (req, res, next) => {
        try {
            const data = source === "body" ? req.body : req.params;
            const validatedData = await schema.parseAsync(data);
            if (source === "body") {
                req.body = validatedData;
            }
            else {
                req.params = validatedData;
            }
            next();
        }
        catch (error) {
            if (error instanceof ZodError) {
                const details = error.issues.map((issue) => ({
                    field: issue.path.join("."),
                    message: issue.message,
                }));
                res.status(400).json({
                    error: "Validation failed",
                    details,
                });
            }
            else {
                // Unexpected error in the validation layer — do not expose internals
                res.status(500).json({
                    error: "Internal server error",
                });
            }
        }
    };
}
//# sourceMappingURL=middleware.js.map