import { z } from "zod";
export declare const lookupTagParamsSchema: z.ZodObject<{
    tag: z.ZodPipeline<z.ZodEffects<z.ZodString, string, string>, z.ZodString>;
}, "strip", z.ZodTypeAny, {
    tag: string;
}, {
    tag: string;
}>;
export type LookupTagParams = z.infer<typeof lookupTagParamsSchema>;
//# sourceMappingURL=lookupTagSchema.d.ts.map