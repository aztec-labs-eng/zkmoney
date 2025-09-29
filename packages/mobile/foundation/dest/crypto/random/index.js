import { randomBytes as cryptoRandomBytes } from 'bb-rn.js';
export function randomBytes(len) {
    return Buffer.from(cryptoRandomBytes(len));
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
export const randomInt = (max) => {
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
export const randomBigInt = (max) => {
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi8uLi9zcmMvY3J5cHRvL3JhbmRvbS9pbmRleC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQUUsV0FBVyxJQUFJLGlCQUFpQixFQUFFLE1BQU0sVUFBVSxDQUFDO0FBRTVELE1BQU0sVUFBVSxXQUFXLENBQUMsR0FBVztJQUNyQyxPQUFRLE1BQU0sQ0FBQyxJQUFJLENBQUMsaUJBQWlCLENBQUMsR0FBRyxDQUFDLENBQUMsQ0FBQTtBQUM3QyxDQUFDO0FBR0QsaURBQWlEO0FBQ2pELG1DQUFtQztBQUVuQyxtRUFBbUU7QUFFbkUsNkRBQTZEO0FBQzdELHNEQUFzRDtBQUN0RCxnQ0FBZ0M7QUFFaEMsTUFBTTtBQUNOLHNFQUFzRTtBQUN0RSxzREFBc0Q7QUFDdEQsTUFBTTtBQUNOLGdFQUFnRTtBQUNoRSxrQ0FBa0M7QUFFbEMsb0NBQW9DO0FBQ3BDLDBGQUEwRjtBQUUxRixzQ0FBc0M7QUFDdEMsa0NBQWtDO0FBQ2xDLDBEQUEwRDtBQUMxRCxzQ0FBc0M7QUFDdEMsc0RBQXNEO0FBQ3RELFFBQVE7QUFDUix5Q0FBeUM7QUFDekMsTUFBTTtBQUVOLDZCQUE2QjtBQUM3QixJQUFJO0FBRUosTUFBTTtBQUNOLG1GQUFtRjtBQUNuRixNQUFNO0FBQ04sd0RBQXdEO0FBQ3hELHlEQUF5RDtBQUN6RCx1Q0FBdUM7QUFDdkMsc0NBQXNDO0FBQ3RDLE1BQU07QUFFTixrQ0FBa0M7QUFDbEMsNkNBQTZDO0FBQzdDLHFDQUFxQztBQUNyQyxtQ0FBbUM7QUFFbkMsc0RBQXNEO0FBQ3RELCtCQUErQjtBQUMvQix3Q0FBd0M7QUFDeEMsc0NBQXNDO0FBQ3RDLDZDQUE2QztBQUM3Qyx5Q0FBeUM7QUFDekMseURBQXlEO0FBQ3pELFlBQVk7QUFDWixpQ0FBaUM7QUFDakMsUUFBUTtBQUVSLHFCQUFxQjtBQUNyQixNQUFNO0FBRU4sc0VBQXNFO0FBQ3RFLG1FQUFtRTtBQUNuRSx5Q0FBeUM7QUFDekMscUNBQXFDO0FBQ3JDLGlDQUFpQztBQUNqQyxNQUFNO0FBRU4sb0VBQW9FO0FBQ3BFLDBHQUEwRztBQUMxRyxzQ0FBc0M7QUFDdEMsb0NBQW9DO0FBQ3BDLG1EQUFtRDtBQUNuRCxNQUFNO0FBQ04sbUJBQW1CO0FBQ25CLEtBQUs7QUFFTCxNQUFNO0FBQ04sNkRBQTZEO0FBQzdELE1BQU07QUFDTiw0RUFBNEU7QUFDNUUseURBQXlEO0FBQ3pELHVDQUF1QztBQUN2QyxzQ0FBc0M7QUFDdEMsTUFBTTtBQUVOLG9DQUFvQztBQUNwQyw0Q0FBNEM7QUFDNUMsS0FBSztBQUVMOzs7Ozs7R0FNRztBQUNILE1BQU0sQ0FBQyxNQUFNLFNBQVMsR0FBRyxDQUFDLEdBQVcsRUFBRSxFQUFFO0lBQ3ZDLE1BQU0sWUFBWSxHQUFHLFdBQVcsQ0FBQyxDQUFDLENBQUMsQ0FBQyxDQUFDLHVDQUF1QztJQUM1RSxNQUFNLFNBQVMsR0FBRyxRQUFRLENBQUMsWUFBWSxDQUFDLFFBQVEsQ0FBQyxLQUFLLENBQUMsRUFBRSxFQUFFLENBQUMsQ0FBQyxDQUFDLHFDQUFxQztJQUNuRyxPQUFPLFNBQVMsR0FBRyxHQUFHLENBQUMsQ0FBQyxvREFBb0Q7QUFDOUUsQ0FBQyxDQUFDO0FBRUY7Ozs7OztHQU1HO0FBQ0gsTUFBTSxDQUFDLE1BQU0sWUFBWSxHQUFHLENBQUMsR0FBVyxFQUFFLEVBQUU7SUFDMUMsTUFBTSxZQUFZLEdBQUcsV0FBVyxDQUFDLENBQUMsQ0FBQyxDQUFDLENBQUMsdUNBQXVDO0lBQzVFLE1BQU0sWUFBWSxHQUFHLE1BQU0sQ0FBQyxLQUFLLFlBQVksQ0FBQyxRQUFRLENBQUMsS0FBSyxDQUFDLEVBQUUsQ0FBQyxDQUFDLENBQUMscUNBQXFDO0lBQ3ZHLE9BQU8sWUFBWSxHQUFHLEdBQUcsQ0FBQyxDQUFDLG9EQUFvRDtBQUNqRixDQUFDLENBQUM7QUFFRjs7O0dBR0c7QUFDSCxNQUFNLENBQUMsTUFBTSxhQUFhLEdBQUcsR0FBRyxFQUFFO0lBQ2hDLE1BQU0sWUFBWSxHQUFHLFdBQVcsQ0FBQyxDQUFDLENBQUMsQ0FBQyxDQUFDLGlDQUFpQztJQUN0RSxNQUFNLFVBQVUsR0FBRyxZQUFZLENBQUMsQ0FBQyxDQUFDLENBQUM7SUFDbkMsT0FBTyxVQUFVLEdBQUcsQ0FBQyxLQUFLLENBQUMsQ0FBQyxDQUFDLHNEQUFzRDtBQUNyRixDQUFDLENBQUMifQ==