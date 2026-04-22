import { z } from "zod";
export declare const hashSchema: z.ZodEffects<z.ZodString, string, string>;
export declare const encryptedDataSchema: z.ZodEffects<z.ZodEffects<z.ZodString, string, string>, string, string>;
/**
 * Store paylink request body schema
 */
export declare const storePaylinkSchema: z.ZodObject<{
    hash: z.ZodEffects<z.ZodString, string, string>;
    encryptedData: z.ZodEffects<z.ZodEffects<z.ZodString, string, string>, string, string>;
}, "strip", z.ZodTypeAny, {
    hash: string;
    encryptedData: string;
}, {
    hash: string;
    encryptedData: string;
}>;
/**
 * Get paylink params schema
 */
export declare const getPaylinkParamsSchema: z.ZodObject<{
    hash: z.ZodEffects<z.ZodString, string, string>;
}, "strip", z.ZodTypeAny, {
    hash: string;
}, {
    hash: string;
}>;
/**
 * Type exports
 */
export type StorePaylinkRequest = z.infer<typeof storePaylinkSchema>;
export type GetPaylinkParams = z.infer<typeof getPaylinkParamsSchema>;
//# sourceMappingURL=schemas.d.ts.map