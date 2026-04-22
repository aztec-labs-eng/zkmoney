import { z } from "zod";
export declare const depositAddressParamsSchema: z.ZodObject<{
    tag: z.ZodPipeline<z.ZodEffects<z.ZodString, string, string>, z.ZodString>;
}, "strip", z.ZodTypeAny, {
    tag: string;
}, {
    tag: string;
}>;
export type DepositAddressParams = z.infer<typeof depositAddressParamsSchema>;
//# sourceMappingURL=depositAddressSchema.d.ts.map