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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJpbmRleC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSw4RUFBOEU7QUFDOUUsT0FBTyxFQUFFLE1BQU0sRUFBRSxNQUFNLFFBQVEsQ0FBQztBQUNoQyxPQUFPLEVBQUUsRUFBRSxFQUFFLE1BQU0sMkJBQTJCLENBQUM7QUFDL0MsT0FBTyxFQUFrQixNQUFNLGlDQUFpQyxDQUFDO0FBRWpFOzs7O0dBSUc7QUFDSCxNQUFNLFVBQVUsYUFBYSxDQUFDLEtBQWtCO0lBQzlDLE1BQU0sSUFBSSxLQUFLLENBQ2IsdURBQXVEO1FBQ3ZELDhEQUE4RCxDQUMvRCxDQUFDO0FBQ0osQ0FBQztBQUVEOzs7OztHQUtHO0FBQ0gsTUFBTSxVQUFVLDBCQUEwQixDQUFDLEtBQWtCLEVBQUUsU0FBaUI7SUFDOUUsTUFBTSxJQUFJLEtBQUssQ0FDYixvRUFBb0U7UUFDcEUsOERBQThELENBQy9ELENBQUM7QUFDSixDQUFDO0FBRUQsTUFBTSxVQUFVLHVCQUF1QixDQUFDLEtBQWtCO0lBQ3hELE1BQU0sSUFBSSxLQUFLLENBQ2IsaUVBQWlFO1FBQ2pFLDhEQUE4RCxDQUMvRCxDQUFDO0FBQ0osQ0FBQztBQUVEOzs7O0dBSUc7QUFDSCxNQUFNLFVBQVUsb0JBQW9CLENBQUMsS0FBa0I7SUFDckQsTUFBTSxJQUFJLEtBQUssQ0FDYiw4REFBOEQ7UUFDOUQsOERBQThELENBQy9ELENBQUM7QUFDSixDQUFDO0FBRUQsTUFBTSxVQUFVLGtCQUFrQixDQUFDLEtBQWE7SUFDOUMsTUFBTSxJQUFJLEtBQUssQ0FDYiw0REFBNEQ7UUFDNUQsOERBQThELENBQy9ELENBQUM7QUFDSixDQUFDIn0=