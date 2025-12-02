import { randomBytes as cryptoRandomBytes } from '@aztec/bb.js';

export function randomBytes(len: number) {  
  return  Buffer.from(cryptoRandomBytes(len))
}


// import { getBBClient } from '../bb-client.js';
// import { Buffer } from 'buffer';

// import { RandomnessSingleton } from './randomness_singleton.js';

// // Cache for random bytes to maintain synchronous behavior
// let randomBytesCache = new Map<number, Buffer[]>();
// let cacheInitialized = false;

// /**
//  * Initialize the random bytes cache by pre-generating common sizes
//  * This should be called during application startup
//  */
// export async function initRandomBytesCache(): Promise<void> {
//   if (cacheInitialized) return;
  
//   const bbClient = getBBClient();
//   const commonSizes = [8, 16, 20, 32, 64]; // Common sizes used throughout the codebase
  
//   for (const size of commonSizes) {
//     const cache: Buffer[] = [];
//     // Pre-generate 100 random byte arrays of each size
//     for (let i = 0; i < 100; i++) {
//       cache.push(await bbClient.randomBytes(size));
//     }
//     randomBytesCache.set(size, cache);
//   }
  
//   cacheInitialized = true;
// }

// /**
//  * Synchronous random bytes function that uses cache or deterministic generation
//  */
// export const randomBytes = (len: number): Buffer => {
//   const singleton = RandomnessSingleton.getInstance();
//   if (singleton.isDeterministic()) {
//     return singleton.getBytes(len);
//   }

//   // Use cache for common sizes
//   const cache = randomBytesCache.get(len);
//   if (cache && cache.length > 0) {
//     const result = cache.pop()!;
    
//     // Refill cache asynchronously when it gets low
//     if (cache.length < 10) {
//       const bbClient = getBBClient();
//       // Refill cache in background
//       Promise.resolve().then(async () => {
//         for (let i = 0; i < 50; i++) {
//           cache.push(await bbClient.randomBytes(len));
//         }
//       }).catch(console.error);
//     }
    
//     return result;
//   }

//   // Fallback: use crypto.getRandomValues for browser compatibility
//   if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
//     const array = new Uint8Array(len);
//     crypto.getRandomValues(array);
//     return Buffer.from(array);
//   }

//   // Final fallback: pseudo-random (not cryptographically secure)
//   console.warn(`Using pseudo-random fallback for ${len} bytes. This is not cryptographically secure.`);
//   const result = Buffer.alloc(len);
//   for (let i = 0; i < len; i++) {
//     result[i] = Math.floor(Math.random() * 256);
//   }
//   return result;
// };

// /**
//  * Async version of randomBytes that always uses bb-server
//  */
// export const randomBytesAsync = async (len: number): Promise<Buffer> => {
//   const singleton = RandomnessSingleton.getInstance();
//   if (singleton.isDeterministic()) {
//     return singleton.getBytes(len);
//   }

//   const bbClient = getBBClient();
//   return await bbClient.randomBytes(len);
// };

/**
 * Generate a random integer less than max.
 * @param max - The maximum value.
 * @returns A random integer.
 *
 * TODO(#3949): This is insecure as it's modulo biased. Nuke or safeguard before mainnet.
 */
export const randomInt = (max: number) => {
  const randomBuffer = randomBytes(6); // Generate a buffer of 6 random bytes.
  const randomInt = parseInt(randomBuffer.toString('hex'), 16); // Convert buffer to a large integer.
  return randomInt % max; // Use modulo to ensure the result is less than max.
};

/**
 * Generate a random bigint less than max.
 * @param max - The maximum value.
 * @returns A random bigint.
 *
 * TODO(#3949): This is insecure as it's modulo biased. Nuke or safeguard before mainnet.
 */
export const randomBigInt = (max: bigint) => {
  const randomBuffer = randomBytes(8); // Generate a buffer of 8 random bytes.
  const randomBigInt = BigInt(`0x${randomBuffer.toString('hex')}`); // Convert buffer to a large integer.
  return randomBigInt % max; // Use modulo to ensure the result is less than max.
};

/**
 * Generate a random boolean value.
 * @returns A random boolean value.
 */
export const randomBoolean = () => {
  const randomBuffer = randomBytes(1); // Generate a single random byte.
  const randomByte = randomBuffer[0];
  return randomByte % 2 === 0; // Use modulo to determine if the byte is even or odd.
};
