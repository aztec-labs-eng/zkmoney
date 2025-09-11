// Sync methods are not supported in React Native - use async versions instead
import { Buffer } from 'buffer';
import { Fr } from '../../../fields/fields.js';
import {} from '../../../serialize/serialize.js';
/**
 * Create a poseidon hash (field) from an array of input fields.
 * @param input - The input fields to hash.
 * @returns The poseidon hash.
 */
export function poseidon2Hash(input) {
    throw new Error('Sync poseidon2Hash is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
/**
 * Create a poseidon hash (field) from an array of input fields and a domain separator.
 * @param input - The input fields to hash.
 * @param separator - The domain separator.
 * @returns The poseidon hash.
 */
export function poseidon2HashWithSeparator(input, separator) {
    throw new Error('Sync poseidon2HashWithSeparator is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
export function poseidon2HashAccumulate(input) {
    throw new Error('Sync poseidon2HashAccumulate is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
/**
 * Runs a Poseidon2 permutation.
 * @param input the input state. Expected to be of size 4.
 * @returns the output state, size 4.
 */
export function poseidon2Permutation(input) {
    throw new Error('Sync poseidon2Permutation is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
export function poseidon2HashBytes(input) {
    throw new Error('Sync poseidon2HashBytes is not supported in React Native. ' +
        'Use the async version from @aztec/foundation/crypto instead.');
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyIuLi8uLi8uLi8uLi9zcmMvY3J5cHRvL3N5bmMvcG9zZWlkb24vaW5kZXgudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsOEVBQThFO0FBQzlFLE9BQU8sRUFBRSxNQUFNLEVBQUUsTUFBTSxRQUFRLENBQUM7QUFDaEMsT0FBTyxFQUFFLEVBQUUsRUFBRSxNQUFNLDJCQUEyQixDQUFDO0FBQy9DLE9BQU8sRUFBa0IsTUFBTSxpQ0FBaUMsQ0FBQztBQUVqRTs7OztHQUlHO0FBQ0gsTUFBTSxVQUFVLGFBQWEsQ0FBQyxLQUFrQjtJQUM5QyxNQUFNLElBQUksS0FBSyxDQUNiLHVEQUF1RDtRQUN2RCw4REFBOEQsQ0FDL0QsQ0FBQztBQUNKLENBQUM7QUFFRDs7Ozs7R0FLRztBQUNILE1BQU0sVUFBVSwwQkFBMEIsQ0FBQyxLQUFrQixFQUFFLFNBQWlCO0lBQzlFLE1BQU0sSUFBSSxLQUFLLENBQ2Isb0VBQW9FO1FBQ3BFLDhEQUE4RCxDQUMvRCxDQUFDO0FBQ0osQ0FBQztBQUVELE1BQU0sVUFBVSx1QkFBdUIsQ0FBQyxLQUFrQjtJQUN4RCxNQUFNLElBQUksS0FBSyxDQUNiLGlFQUFpRTtRQUNqRSw4REFBOEQsQ0FDL0QsQ0FBQztBQUNKLENBQUM7QUFFRDs7OztHQUlHO0FBQ0gsTUFBTSxVQUFVLG9CQUFvQixDQUFDLEtBQWtCO0lBQ3JELE1BQU0sSUFBSSxLQUFLLENBQ2IsOERBQThEO1FBQzlELDhEQUE4RCxDQUMvRCxDQUFDO0FBQ0osQ0FBQztBQUVELE1BQU0sVUFBVSxrQkFBa0IsQ0FBQyxLQUFhO0lBQzlDLE1BQU0sSUFBSSxLQUFLLENBQ2IsNERBQTREO1FBQzVELDhEQUE4RCxDQUMvRCxDQUFDO0FBQ0osQ0FBQyJ9