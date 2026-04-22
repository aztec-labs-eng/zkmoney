import { z } from "zod";
export declare const resolveOwnerParamsSchema: z.ZodObject<{
    address: z.ZodString;
}, "strip", z.ZodTypeAny, {
    address: string;
}, {
    address: string;
}>;
export type ResolveOwnerParams = z.infer<typeof resolveOwnerParamsSchema>;
//# sourceMappingURL=resolveOwnerSchema.d.ts.map