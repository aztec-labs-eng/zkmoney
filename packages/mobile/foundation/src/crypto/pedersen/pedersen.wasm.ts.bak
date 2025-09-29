// HTTP-based implementation for React Native - calls bb-server instead of using @aztec/bb.js
import { Buffer } from 'buffer';
import { Fr } from '../../fields/fields.js';
import { type Fieldable, serializeToFields } from '../../serialize/serialize.js';
import { getBBClient } from '../bb-client.js';

/**
 * Create a pedersen commitment (point) from an array of input fields.
 * Left pads any inputs less than 32 bytes.
 */
export async function pedersenCommit(input: Buffer[], offset = 0) {
  if (!input.every(i => i.length <= 32)) {
    throw new Error('All Pedersen Commit input buffers must be <= 32 bytes.');
  }
  input = input.map(i => (i.length < 32 ? Buffer.concat([Buffer.alloc(32 - i.length, 0), i]) : i));
  
  const bbClient = getBBClient();
  const point = await bbClient.pedersenCommit(input.map(i => Array.from(i)), offset);
  
  // Return as Buffer arrays
  return [Buffer.from(point.x), Buffer.from(point.y)];
}

/**
 * Create a pedersen hash (field) from an array of input fields.
 * @param input - The input fieldables to hash.
 * @param index - The separator index to use for the hash.
 * @returns The pedersen hash.
 */
export async function pedersenHash(input: Fieldable[], index = 0): Promise<Fr> {
  const inputFields = serializeToFields(input);
  
  const bbClient = getBBClient();
  const hash = await bbClient.pedersenHash(inputFields.map(i => Array.from(i.toBuffer())), index);
  
  return Fr.fromBuffer(Buffer.from(hash));
}

/**
 * Create a pedersen hash from an arbitrary length buffer.
 */
export async function pedersenHashBuffer(input: Buffer, index = 0) {
  const bbClient = getBBClient();
  const result = await bbClient.pedersenHashBuffer(Array.from(input), index);
  
  return Buffer.from(result);
}
