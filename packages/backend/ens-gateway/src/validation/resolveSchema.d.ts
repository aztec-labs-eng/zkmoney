import { z } from "zod";
export declare const resolveParamsSchema: z.ZodObject<{
    sender: z.ZodString;
    data: z.ZodString;
}, "strip", z.ZodTypeAny, {
    data: string;
    sender: string;
}, {
    data: string;
    sender: string;
}>;
export type ResolveParams = z.infer<typeof resolveParamsSchema>;
//# sourceMappingURL=resolveSchema.d.ts.map