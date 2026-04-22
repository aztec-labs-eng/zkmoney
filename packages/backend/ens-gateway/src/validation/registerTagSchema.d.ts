import { z } from "zod";
export declare const registerTagSchema: z.ZodObject<{
    tag: z.ZodPipeline<z.ZodEffects<z.ZodString, string, string>, z.ZodString>;
    l2Address: z.ZodString;
    taggingPublicKey: z.ZodString;
    rollupId: z.ZodString;
    signature: z.ZodString;
    attestAssertion: z.ZodOptional<z.ZodString>;
    keyId: z.ZodOptional<z.ZodString>;
    spendingPublicKey: z.ZodOptional<z.ZodString>;
    viewingKeyNodeXpriv: z.ZodOptional<z.ZodString>;
    refundBasePublicKey: z.ZodOptional<z.ZodString>;
    stealthSignature: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    signature: string;
    rollupId: string;
    l2Address: string;
    tag: string;
    taggingPublicKey: string;
    spendingPublicKey?: string | undefined;
    viewingKeyNodeXpriv?: string | undefined;
    refundBasePublicKey?: string | undefined;
    stealthSignature?: string | undefined;
    attestAssertion?: string | undefined;
    keyId?: string | undefined;
}, {
    signature: string;
    rollupId: string;
    l2Address: string;
    tag: string;
    taggingPublicKey: string;
    spendingPublicKey?: string | undefined;
    viewingKeyNodeXpriv?: string | undefined;
    refundBasePublicKey?: string | undefined;
    stealthSignature?: string | undefined;
    attestAssertion?: string | undefined;
    keyId?: string | undefined;
}>;
export type RegisterTagRequest = z.infer<typeof registerTagSchema>;
//# sourceMappingURL=registerTagSchema.d.ts.map