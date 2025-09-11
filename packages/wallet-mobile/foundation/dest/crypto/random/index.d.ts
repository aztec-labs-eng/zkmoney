import { Buffer } from 'buffer';
/**
 * Initialize the random bytes cache by pre-generating common sizes
 * This should be called during application startup
 */
export declare function initRandomBytesCache(): Promise<void>;
/**
 * Synchronous random bytes function that uses cache or deterministic generation
 */
export declare const randomBytes: (len: number) => Buffer;
/**
 * Async version of randomBytes that always uses bb-server
 */
export declare const randomBytesAsync: (len: number) => Promise<Buffer>;
/**
 * Generate a random integer less than max.
 * @param max - The maximum value.
 * @returns A random integer.
 *
 * TODO(#3949): This is insecure as it's modulo biased. Nuke or safeguard before mainnet.
 */
export declare const randomInt: (max: number) => number;
/**
 * Generate a random bigint less than max.
 * @param max - The maximum value.
 * @returns A random bigint.
 *
 * TODO(#3949): This is insecure as it's modulo biased. Nuke or safeguard before mainnet.
 */
export declare const randomBigInt: (max: bigint) => bigint;
/**
 * Generate a random boolean value.
 * @returns A random boolean value.
 */
export declare const randomBoolean: () => boolean;
//# sourceMappingURL=index.d.ts.map