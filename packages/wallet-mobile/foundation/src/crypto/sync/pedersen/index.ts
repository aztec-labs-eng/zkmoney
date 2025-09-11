// Sync methods are not supported in React Native - use async versions instead
import { Buffer } from 'buffer';
import { Fr } from '../../../fields/fields.js';
import { type Fieldable } from '../../../serialize/serialize.js';

/**
 * Create a pedersen commitment (point) from an array of input fields.
 * Left pads any inputs less than 32 bytes.
 */
export function pedersenCommit(input: Buffer[], offset = 0) {
  throw new Error(
    'Sync pedersenCommit is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}

/**
 * Create a pedersen hash (field) from an array of input fields.
 * @param input - The input fieldables to hash.
 * @param index - The separator index to use for the hash.
 * @returns The pedersen hash.
 */
export function pedersenHash(input: Fieldable[], index = 0): Fr {
  throw new Error(
    'Sync pedersenHash is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}

/**
 * Create a pedersen hash from an arbitrary length buffer.
 */
export function pedersenHashBuffer(input: Buffer, index = 0) {
  throw new Error(
    'Sync pedersenHashBuffer is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}
