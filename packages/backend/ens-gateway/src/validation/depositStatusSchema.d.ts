import { z } from "zod";
export declare const depositStatusParamsSchema: z.ZodObject<{
    depositAddress: z.ZodString;
}, "strip", z.ZodTypeAny, {
    depositAddress: string;
}, {
    depositAddress: string;
}>;
export type DepositStatusParams = z.infer<typeof depositStatusParamsSchema>;
//# sourceMappingURL=depositStatusSchema.d.ts.map