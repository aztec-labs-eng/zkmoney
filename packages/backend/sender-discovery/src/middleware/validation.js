import { ZodError } from "zod";
/**
 * Middleware factory for validating request data with Zod schemas
 * @param schema - Zod schema to validate against
 * @param source - Where to get data from ('body' or 'params')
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
                const errors = error.issues.map((err) => ({
                    field: err.path.join("."),
                    message: err.message,
                }));
                res.status(400).json({
                    error: "Validation failed",
                    details: errors,
                });
            }
            else {
                console.error("Validation middleware error:", error);
                res.status(500).json({
                    error: "Internal validation error",
                });
            }
        }
    };
}
//# sourceMappingURL=validation.js.map