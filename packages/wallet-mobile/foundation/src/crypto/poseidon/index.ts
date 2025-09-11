// HTTP-based implementation for React Native - calls bb-server instead of using @aztec/bb.js
import { Buffer } from 'buffer';
import { Fr } from '../../fields/fields.js';
import { type Fieldable, serializeToFields } from '../../serialize/serialize.js';
import { getBBClient } from '../bb-client.js';
/**
 * Create a poseidon hash (field) from an array of input fields.
 * @param input - The input fields to hash.
 * @returns The poseidon hash.
 */
export async function poseidon2Hash(input: Fieldable[]): Promise<Fr> {
  const inputFields = serializeToFields(input);
  
  const bbClient = getBBClient();
  const result = await bbClient.poseidon2Hash(inputFields.map(field => field.toBuffer()));

  return Fr.fromBuffer(Buffer.from(result));
}

/**
 * Create a poseidon hash (field) from an array of input fields and a domain separator.
 * @param input - The input fields to hash.
 * @param separator - The domain separator.
 * @returns The poseidon hash.
 */
export async function poseidon2HashWithSeparator(input: Fieldable[], separator: number): Promise<Fr> {
  console.log("poseidon2HashWithSeparator", input, separator)
  const inputFields = serializeToFields(input);
  // Don't add separator here - the BB server will add it
  
  const bbClient = getBBClient();
  const result = await bbClient.poseidon2HashWithSeparator(inputFields.map(field => field.toBuffer()), separator);

  return Fr.fromBuffer(Buffer.from(result));
}

export async function poseidon2HashAccumulate(input: Fieldable[]): Promise<Fr> {
  const inputFields = serializeToFields(input);
  
  const bbClient = getBBClient();
  const result = await bbClient.poseidon2HashAccumulate(inputFields.map(field => field.toBuffer()));

  return Fr.fromBuffer(Buffer.from(result));
}

/**
 * Runs a Poseidon2 permutation.
 * @param input the input state. Expected to be of size 4.
 * @returns the output state, size 4.
 */
export async function poseidon2Permutation(input: Fieldable[]): Promise<Fr[]> {
  const inputFields = serializeToFields(input);
  
  const bbClient = getBBClient();
  const result = await bbClient.poseidon2Permutation(inputFields.map(field => field.toBuffer()));

  return result.map((buffer: Buffer) => Fr.fromBuffer(buffer));
}

export async function poseidon2HashBytes(input: Buffer): Promise<Fr> {
  const bbClient = getBBClient();
  const result = await bbClient.poseidon2HashBytes(input);

  return Fr.fromBuffer(Buffer.from(result));
}
