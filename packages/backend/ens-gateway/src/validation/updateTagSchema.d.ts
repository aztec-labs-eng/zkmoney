import { z } from "zod";
export declare const updateTagSchema: z.ZodObject<{
    oldTag: z.ZodPipeline<z.ZodEffects<z.ZodString, string, string>, z.ZodString>;
    newTag: z.ZodPipeline<z.ZodEffects<z.ZodString, string, string>, z.ZodString>;
    l2Address: z.ZodString;
    signature: z.ZodString;
    attestAssertion: z.ZodOptional<z.ZodString>;
    keyId: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    signature: string;
    l2Address: string;
    oldTag: string;
    newTag: string;
    attestAssertion?: string | undefined;
    keyId?: string | undefined;
}, {
    signature: string;
    l2Address: string;
    oldTag: string;
    newTag: string;
    attestAssertion?: string | undefined;
    keyId?: string | undefined;
}>;
export type UpdateTagRequest = z.infer<typeof updateTagSchema>;
//# sourceMappingURL=updateTagSchema.d.ts.map