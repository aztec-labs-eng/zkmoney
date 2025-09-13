/**
 * BB Server Client Configuration
 *
 * This module provides a centralized BB server client that replaces BarretenbergSync
 * for all cryptographic operations in the foundation library.
 */
import { Buffer } from 'buffer';
export interface BBServerConfig {
    baseUrl: string;
    timeout?: number;
    maxRetries?: number;
    retryDelay?: number;
}
export declare class BBServerClient {
    private baseUrl;
    private timeout;
    private maxRetries;
    private retryDelay;
    private requestQueue;
    private lastRequestTime;
    private minRequestInterval;
    private cache;
    private cacheTimeout;
    constructor(config: BBServerConfig);
    private sleep;
    private getCacheKey;
    private isCacheable;
    private throttledRequest;
    private executeRequest;
    private bufferToHex;
    private hexToBuffer;
    clearCache(): void;
    getCacheStats(): {
        size: number;
        keys: string[];
    };
    health(): Promise<{
        status: string;
        timestamp: string;
    }>;
    aesEncryptBufferCbc(data: Uint8Array, iv: Uint8Array, key: Uint8Array, length?: number): Promise<Buffer>;
    aesDecryptBufferCbc(data: Uint8Array, iv: Uint8Array, key: Uint8Array, length?: number): Promise<Buffer>;
    ecdsaComputePublicKey(privateKey: Buffer, curve?: "secp256k1" | "secp256r1"): Promise<Buffer>;
    ecdsaConstructSignature(message: Uint8Array, privateKey: Buffer, curve?: "secp256k1" | "secp256r1"): Promise<{
        r: Buffer;
        s: Buffer;
        v: Buffer;
    }>;
    ecdsaRecoverPublicKey(message: Uint8Array, r: Buffer, s: Buffer, v: Buffer, curve?: "secp256k1" | "secp256r1"): Promise<Buffer>;
    ecdsaVerifySignature(message: Uint8Array, publicKey: Buffer, r: Buffer, s: Buffer, v: Buffer, curve?: "secp256k1" | "secp256r1"): Promise<boolean>;
    eccGrumpkinMul(point: Buffer, scalar: Buffer): Promise<Buffer>;
    eccGrumpkinAdd(pointA: Buffer, pointB: Buffer): Promise<Buffer>;
    eccGrumpkinBatchMul(points: Buffer[], scalar: Buffer): Promise<Buffer[]>;
    eccGrumpkinGetRandomScalarModCircuitModulus(): Promise<Buffer>;
    eccGrumpkinReduce512BufferModCircuitModulus(buffer: Buffer): Promise<Buffer>;
    schnorrComputePublicKey(privateKey: Buffer): Promise<Buffer>;
    schnorrConstructSignature(message: Uint8Array, privateKey: Buffer): Promise<{
        s: Buffer;
        e: Buffer;
    }>;
    schnorrVerifySignature(message: Uint8Array, publicKey: Buffer, s: Buffer, e: Buffer): Promise<boolean>;
    eccSecp256k1Mul(point: Uint8Array, scalar: Uint8Array): Promise<Buffer>;
    eccSecp256k1GetRandomScalarModCircuitModulus(): Promise<Buffer>;
    eccSecp256k1Reduce512BufferModCircuitModulus(buffer: Buffer): Promise<Buffer>;
    bn254FrSqrt(field: Buffer): Promise<Buffer | null>;
    acirVkAsFieldsMegaHonk(input: Buffer): Promise<Buffer[]>;
    pedersenCommit(input: Buffer[], offset?: number): Promise<{
        x: Buffer;
        y: Buffer;
    }>;
    pedersenHash(input: Buffer[], index?: number): Promise<Buffer>;
    pedersenHashBuffer(input: Buffer, index?: number): Promise<Buffer>;
    poseidon2Hash(input: Buffer[]): Promise<Buffer>;
    poseidon2HashWithSeparator(input: Buffer[], separator: number): Promise<Buffer>;
    poseidon2HashAccumulate(input: Buffer[]): Promise<Buffer>;
    poseidon2Permutation(input: Buffer[]): Promise<Buffer[]>;
    poseidon2HashBytes(input: Buffer): Promise<Buffer>;
    randomBytes(length: number): Promise<Buffer>;
}
export declare const createBBServerClient: (config: BBServerConfig) => BBServerClient;
/**
 * Get or create the BB server client instance
 * @returns BB server client instance
 */
export declare function getBBClient(): any;
/**
 * Initialize the BB server client with custom configuration
 * @param baseUrl - BB server base URL
 * @param timeout - Request timeout in milliseconds
 * @param maxRetries - Maximum number of retry attempts
 * @param retryDelay - Initial delay between retries in milliseconds
 */
export declare function initBBClient(baseUrl: string, timeout?: number, maxRetries?: number, retryDelay?: number): void;
/**
 * Reset the BB server client (mainly for testing)
 */
export declare function resetBBClient(): void;
//# sourceMappingURL=bb-client.d.ts.map