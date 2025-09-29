// bb-rn.js implementation - calls bb-swift via CLI for testing
import { Buffer } from 'buffer';
import { Fr } from '../../fields/fields.js';
import { type Fieldable, serializeToFields } from '../../serialize/serialize.js';
import { BarretenbergSyncTest, Fr as FrBarretenberg } from 'bb-rn.js';

/**
 * Create a pedersen commitment (point) from an array of input fields.
 * Left pads any inputs less than 32 bytes.
 */
export async function pedersenCommit(input: Buffer[], offset = 0) {
  if (!input.every(i => i.length <= 32)) {
    throw new Error('All Pedersen Commit input buffers must be <= 32 bytes.');
  }
  input = input.map(i => (i.length < 32 ? Buffer.concat([Buffer.alloc(32 - i.length, 0), i]) : i));
  
  const api = await BarretenbergSyncTest.initSingleton();
  const point = await api.pedersenCommit(input.map(i => FrBarretenberg.fromBuffer(i)), offset);
  
  // Return as Buffer arrays
  return [Buffer.from(point.x.toBuffer()), Buffer.from(point.y.toBuffer())];
}

/**
 * Create a pedersen hash (field) from an array of input fields.
 * @param input - The input fieldables to hash.
 * @param index - The separator index to use for the hash.
 * @returns The pedersen hash.
 */
export async function pedersenHash(input: Fieldable[], index = 0): Promise<Fr> {
  const inputFields = serializeToFields(input);
  
  const api = await BarretenbergSyncTest.initSingleton();
  const hash = await api.pedersenHash(inputFields.map(i => FrBarretenberg.fromBuffer(i.toBuffer())), index);
  
  return Fr.fromBuffer(Buffer.from(hash.toBuffer()));
}

/**
 * Create a pedersen hash from an arbitrary length buffer.
 */
export async function pedersenHashBuffer(input: Buffer, index = 0) {
  const api = await BarretenbergSyncTest.initSingleton();
  const result = await api.pedersenHashBuffer(new Uint8Array(input), index);
  
  return Buffer.from(result.toBuffer());
}
