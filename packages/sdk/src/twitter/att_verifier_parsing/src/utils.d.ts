import { secp256k1 } from "@noble/curves/secp256k1";
import type { AttestationData, AttestationRequest } from "./types.js";
/**
 * Encoding utilities
 */
export declare function encodePacked(publicData: AttestationData): number[];
/**
 * Signature utilities
 */
export declare function parseSignature(signatureHex: string): {
    sig: import("@noble/curves/abstract/weierstrass").ECDSASigRecovered;
    compactBytes: number[];
};
export declare function recoverPublicKey(sig: InstanceType<typeof secp256k1.Signature>, messageHash: Uint8Array): {
    x: number[];
    y: number[];
};
/**
 * URL utilities
 */
export declare function parseRequestUrls(requests: AttestationRequest | AttestationRequest[], maxResponseNum: number): number[][];
export declare function parseAllowedUrls(allowedUrls: string[]): number[][];
/**
 * Hashing case utilities
 */
export declare function parseDataHashes(attestationData: any, maxResponseNum: number): number[][];
export declare function parsePlainJsonResponses(privateData: any, maxResponseNum: number): number[][];
//# sourceMappingURL=utils.d.ts.map