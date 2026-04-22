import { type AztecNode } from "@aztec/aztec.js/node";
export declare const rateLimitStore: Map<string, {
    count: number;
    resetTime: number;
}>;
export declare const clearRateLimitStore: () => void;
export declare const checkRateLimit: (ip: string) => boolean;
export declare const isValidEmail: (email: string) => boolean;
export declare const isValidTxHash: (txHash: string) => boolean;
export declare const isValidAztecAddress: (address: string) => boolean;
export declare const isValidPaylink: (paylink: string) => boolean;
export declare const sanitizeEmail: (email: string) => string;
export declare const validateContractExists: (aztecNode: AztecNode, address: string, contractType: string) => Promise<{
    isValid: boolean;
    error?: string;
}>;
//# sourceMappingURL=mailHelper.d.ts.map