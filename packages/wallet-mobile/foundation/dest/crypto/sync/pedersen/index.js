// Sync methods are not supported in React Native - use async versions instead
import { Buffer } from 'buffer';
import { Fr } from '../../../fields/fields.js';
import {} from '../../../serialize/serialize.js';
/**
 * Create a pedersen commitment (point) from an array of input fields.
 * Left pads any inputs less than 32 bytes.
 */
export function pedersenCommit(input, offset = 0) {
    throw new Error('Sync pedersenCommit is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
/**
 * Create a pedersen hash (field) from an array of input fields.
 * @param input - The input fieldables to hash.
 * @param index - The separator index to use for the hash.
 * @returns The pedersen hash.
 */
export function pedersenHash(input, index = 0) {
    throw new Error('Sync pedersenHash is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
/**
 * Create a pedersen hash from an arbitrary length buffer.
 */
export function pedersenHashBuffer(input, index = 0) {
    throw new Error('Sync pedersenHashBuffer is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi8uLi8uLi9zcmMvY3J5cHRvL3N5bmMvcGVkZXJzZW4vaW5kZXgudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsOEVBQThFO0FBQzlFLE9BQU8sRUFBRSxNQUFNLEVBQUUsTUFBTSxRQUFRLENBQUM7QUFDaEMsT0FBTyxFQUFFLEVBQUUsRUFBRSxNQUFNLDJCQUEyQixDQUFDO0FBQy9DLE9BQU8sRUFBa0IsTUFBTSxpQ0FBaUMsQ0FBQztBQUVqRTs7O0dBR0c7QUFDSCxNQUFNLFVBQVUsY0FBYyxDQUFDLEtBQWUsRUFBRSxNQUFNLEdBQUcsQ0FBQztJQUN4RCxNQUFNLElBQUksS0FBSyxDQUNiLHdEQUF3RDtRQUN4RCw4REFBOEQsQ0FDL0QsQ0FBQztBQUNKLENBQUM7QUFFRDs7Ozs7R0FLRztBQUNILE1BQU0sVUFBVSxZQUFZLENBQUMsS0FBa0IsRUFBRSxLQUFLLEdBQUcsQ0FBQztJQUN4RCxNQUFNLElBQUksS0FBSyxDQUNiLHNEQUFzRDtRQUN0RCw4REFBOEQsQ0FDL0QsQ0FBQztBQUNKLENBQUM7QUFFRDs7R0FFRztBQUNILE1BQU0sVUFBVSxrQkFBa0IsQ0FBQyxLQUFhLEVBQUUsS0FBSyxHQUFHLENBQUM7SUFDekQsTUFBTSxJQUFJLEtBQUssQ0FDYiw0REFBNEQ7UUFDNUQsOERBQThELENBQy9ELENBQUM7QUFDSixDQUFDIn0=