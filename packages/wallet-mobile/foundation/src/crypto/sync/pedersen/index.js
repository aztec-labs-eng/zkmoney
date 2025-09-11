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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiaW5kZXguanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJpbmRleC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSw4RUFBOEU7QUFDOUUsT0FBTyxFQUFFLE1BQU0sRUFBRSxNQUFNLFFBQVEsQ0FBQztBQUNoQyxPQUFPLEVBQUUsRUFBRSxFQUFFLE1BQU0sMkJBQTJCLENBQUM7QUFDL0MsT0FBTyxFQUFrQixNQUFNLGlDQUFpQyxDQUFDO0FBRWpFOzs7R0FHRztBQUNILE1BQU0sVUFBVSxjQUFjLENBQUMsS0FBZSxFQUFFLE1BQU0sR0FBRyxDQUFDO0lBQ3hELE1BQU0sSUFBSSxLQUFLLENBQ2Isd0RBQXdEO1FBQ3hELDhEQUE4RCxDQUMvRCxDQUFDO0FBQ0osQ0FBQztBQUVEOzs7OztHQUtHO0FBQ0gsTUFBTSxVQUFVLFlBQVksQ0FBQyxLQUFrQixFQUFFLEtBQUssR0FBRyxDQUFDO0lBQ3hELE1BQU0sSUFBSSxLQUFLLENBQ2Isc0RBQXNEO1FBQ3RELDhEQUE4RCxDQUMvRCxDQUFDO0FBQ0osQ0FBQztBQUVEOztHQUVHO0FBQ0gsTUFBTSxVQUFVLGtCQUFrQixDQUFDLEtBQWEsRUFBRSxLQUFLLEdBQUcsQ0FBQztJQUN6RCxNQUFNLElBQUksS0FBSyxDQUNiLDREQUE0RDtRQUM1RCw4REFBOEQsQ0FDL0QsQ0FBQztBQUNKLENBQUMifQ==