// Sync methods are not supported in React Native - use async versions instead
import { Buffer } from 'buffer';
import { Fr } from '../../../fields/fields.js';
import { type Fieldable } from '../../../serialize/serialize.js';

/**
 * Create a poseidon hash (field) from an array of input fields.
 * @param input - The input fields to hash.
 * @returns The poseidon hash.
 */
export function poseidon2Hash(input: Fieldable[]): Fr {
  throw new Error(
    'Sync poseidon2Hash is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}

/**
 * Create a poseidon hash (field) from an array of input fields and a domain separator.
 * @param input - The input fields to hash.
 * @param separator - The domain separator.
 * @returns The poseidon hash.
 */
export function poseidon2HashWithSeparator(input: Fieldable[], separator: number): Fr {
  throw new Error(
    'Sync poseidon2HashWithSeparator is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}

export function poseidon2HashAccumulate(input: Fieldable[]): Fr {
  throw new Error(
    'Sync poseidon2HashAccumulate is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}

/**
 * Runs a Poseidon2 permutation.
 * @param input the input state. Expected to be of size 4.
 * @returns the output state, size 4.
 */
export function poseidon2Permutation(input: Fieldable[]): Fr[] {
  throw new Error(
    'Sync poseidon2Permutation is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}

export function poseidon2HashBytes(input: Buffer): Fr {
  throw new Error(
    'Sync poseidon2HashBytes is not supported in React Native. ' +
    'Use the async version from @aztec/foundation/crypto instead.'
  );
}
