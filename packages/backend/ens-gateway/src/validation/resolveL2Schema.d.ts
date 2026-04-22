import { z } from "zod";
export declare const resolveL2ParamsSchema: z.ZodObject<{
    tag: z.ZodPipeline<z.ZodEffects<z.ZodString, string, string>, z.ZodString>;
}, "strip", z.ZodTypeAny, {
    tag: string;
}, {
    tag: string;
}>;
export type ResolveL2Params = z.infer<typeof resolveL2ParamsSchema>;
//# sourceMappingURL=resolveL2Schema.d.ts.map