// bb-rn.js implementation - calls bb-swift via CLI for testing
import { Buffer } from 'buffer';
import { Fr } from '@aztec/foundation/curves/bn254';
import { type Fieldable, serializeToFields } from '@aztec/foundation/serialize';
import { BarretenbergNative, Fr as FrBarretenberg } from '@aztec/bb.js';

/**
 * Create a poseidon hash (field) from an array of input fields.
 * @param input - The input fields to hash.
 * @returns The poseidon hash.
 */
export async function poseidon2Hash(input: Fieldable[]): Promise<Fr> {
  const inputFields = serializeToFields(input);
  // console.log(`[poseidon2Hash] numFields=${inputFields.length}, first=${inputFields[0]?.toString().slice(0, 20)}`);
  
  const api = await BarretenbergNative.initSingleton();
  // console.log(`[poseidon2Hash] api ready, calling native...`);
  const result = await api.poseidon2Hash(inputFields.map(field => new FrBarretenberg(field.toBuffer())));

  // console.log(`[poseidon2Hash] OK result=${result.toString().slice(0, 20)}`);
  return Fr.fromBuffer(Buffer.from(result.toBuffer()));
}

/**
 * Create a poseidon hash (field) from an array of input fields and a domain separator.
 * @param input - The input fields to hash.
 * @param separator - The domain separator.
 * @returns The poseidon hash.
 */
export async function poseidon2HashWithSeparator(input: Fieldable[], separator: number): Promise<Fr> {
  // console.log("poseidon2HashWithSeparator", input, separator)
  const inputFields = serializeToFields(input);
  inputFields.unshift(new Fr(separator));
  // Don't add separator here - the API will add it

  const api = await BarretenbergNative.initSingleton();
  const result = await api.poseidon2Hash(inputFields.map(field => new FrBarretenberg(field.toBuffer())));

  // console.log("poseidon2HashWithSeparator result", result.toString())
  return Fr.fromBuffer(Buffer.from(result.toBuffer()));
}

export async function poseidon2HashAccumulate(input: Fieldable[]): Promise<Fr> {
  const inputFields = serializeToFields(input);
  
  const api = await BarretenbergNative.initSingleton();
  const result = await api.poseidon2HashAccumulate(inputFields.map(field => new FrBarretenberg(field.toBuffer())));

  return Fr.fromBuffer(Buffer.from(result.toBuffer()));
}

/**
 * Runs a Poseidon2 permutation.
 * @param input the input state. Expected to be of size 4.
 * @returns the output state, size 4.
 */
export async function poseidon2Permutation(input: Fieldable[]): Promise<Fr[]> {
  // console.log("poseidon2Permutation", input)
  const inputFields = serializeToFields(input);
  
  const api = await BarretenbergNative.initSingleton();
  const result = await api.poseidon2Permutation(inputFields.map(field => new FrBarretenberg(field.toBuffer())));

  // console.log("poseidon2Permutation result", result)
  return result.map((field: FrBarretenberg) => Fr.fromBuffer(Buffer.from(field.toBuffer())));
}

export async function poseidon2HashBytes(input: Buffer): Promise<Fr> {
  const inputFields = [];
  for (let i = 0; i < input.length; i += 31) {
    const fieldBytes = Buffer.alloc(32, 0);
    input.slice(i, i + 31).copy(fieldBytes);

    // Noir builds the bytes as little-endian, so we need to reverse them.
    fieldBytes.reverse();
    inputFields.push(Fr.fromBuffer(fieldBytes));
  }

  const api = await BarretenbergNative.initSingleton();
  const res = await api.poseidon2Hash(
    inputFields.map(i => new FrBarretenberg(i.toBuffer())), // TODO(#4189): remove this stupid conversion
  );

  return Fr.fromBuffer(Buffer.from(res.toBuffer()));
}
