import { z } from "zod";
export declare const registerDeviceSchema: z.ZodObject<{
    senderHash: z.ZodEffects<z.ZodString, string, string>;
    attestation: z.ZodString;
    keyId: z.ZodString;
    devicePublicKey: z.ZodString;
}, "strip", z.ZodTypeAny, {
    keyId: string;
    attestation: string;
    senderHash: string;
    devicePublicKey: string;
}, {
    keyId: string;
    attestation: string;
    senderHash: string;
    devicePublicKey: string;
}>;
export type RegisterDeviceRequest = z.infer<typeof registerDeviceSchema>;
export declare const postTransferSchema: z.ZodObject<{
    senderHash: z.ZodEffects<z.ZodString, string, string>;
    recipientHash: z.ZodEffects<z.ZodString, string, string>;
    encryptedSender: z.ZodString;
    deviceKeyId: z.ZodNumber;
    signature: z.ZodString;
}, "strip", z.ZodTypeAny, {
    signature: string;
    recipientHash: string;
    senderHash: string;
    encryptedSender: string;
    deviceKeyId: number;
}, {
    signature: string;
    recipientHash: string;
    senderHash: string;
    encryptedSender: string;
    deviceKeyId: number;
}>;
export type PostTransferRequest = z.infer<typeof postTransferSchema>;
export declare const getTransfersParamsSchema: z.ZodObject<{
    recipientHash: z.ZodEffects<z.ZodString, string, string>;
}, "strip", z.ZodTypeAny, {
    recipientHash: string;
}, {
    recipientHash: string;
}>;
export type GetTransfersParams = z.infer<typeof getTransfersParamsSchema>;
//# sourceMappingURL=schemas.d.ts.map