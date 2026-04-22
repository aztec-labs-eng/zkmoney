import { z } from "zod";
export declare const attestKeySchema: z.ZodObject<{
    l2Address: z.ZodString;
    taggingPublicKey: z.ZodString;
    keyId: z.ZodString;
    attestation: z.ZodString;
}, "strip", z.ZodTypeAny, {
    l2Address: string;
    taggingPublicKey: string;
    keyId: string;
    attestation: string;
}, {
    l2Address: string;
    taggingPublicKey: string;
    keyId: string;
    attestation: string;
}>;
export type AttestKeyRequest = z.infer<typeof attestKeySchema>;
//# sourceMappingURL=attestKeySchema.d.ts.map