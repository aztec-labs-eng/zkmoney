import { z } from "zod";
export declare const hexString: z.ZodString;
export declare const bigIntStringSchema: z.ZodString;
export declare const bigIntSchema: z.ZodBigInt;
export declare const storeMappingSchema: z.ZodObject<{
    emailHash: z.ZodString;
    subHash: z.ZodString;
    networkId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    subHash: string;
    emailHash: string;
    networkId: string;
}, {
    subHash: string;
    emailHash: string;
    networkId: string;
}>;
export declare const getEmailHashSchema: z.ZodObject<{
    emailHash: z.ZodString;
    networkId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    emailHash: string;
    networkId: string;
}, {
    emailHash: string;
    networkId: string;
}>;
export declare const networkISchema: z.ZodObject<{
    networkId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    networkId: string;
}, {
    networkId: string;
}>;
export declare const jwkNetworkIdSchema: z.ZodObject<{
    jwkId: z.ZodString;
    networkId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    jwkId: string;
    networkId: string;
}, {
    jwkId: string;
    networkId: string;
}>;
export declare const jwkIdSchema: z.ZodObject<{
    jwkId: z.ZodBigInt;
    networkId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    jwkId: bigint;
    networkId: string;
}, {
    jwkId: bigint;
    networkId: string;
}>;
export declare const subHashMappingSchema: z.ZodObject<{
    emailHash: z.ZodString;
    subHash: z.ZodString;
    networkId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    subHash: string;
    emailHash: string;
    networkId: string;
}, {
    subHash: string;
    emailHash: string;
    networkId: string;
}>;
export declare const getSubHashMappingSchema: z.ZodObject<{
    emailHash: z.ZodString;
    networkId: z.ZodString;
}, "strip", z.ZodTypeAny, {
    emailHash: string;
    networkId: string;
}, {
    emailHash: string;
    networkId: string;
}>;
export declare const emailSchema: z.ZodString;
export declare const txHashSchema: z.ZodString;
export declare const aztecAddressSchema: z.ZodString;
export declare const paylinkQuerySchema: z.ZodObject<{
    secret: z.ZodString;
    sender: z.ZodString;
    partial: z.ZodString;
    token: z.ZodString;
}, "strip", z.ZodTypeAny, {
    sender: string;
    token: string;
    partial: string;
    secret: string;
}, {
    sender: string;
    token: string;
    partial: string;
    secret: string;
}>;
export declare const paylinkSchema: z.ZodEffects<z.ZodString, string, string>;
export type StoreMappingInput = z.infer<typeof storeMappingSchema>;
//# sourceMappingURL=validationHelper.d.ts.map