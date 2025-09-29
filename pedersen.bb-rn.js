// bb-rn.js implementation - calls bb-swift via CLI for testing
import { Buffer } from "buffer"
import { Fr } from "../../fields/fields.js"
import { type Fieldable, serializeToFields } from "../../serialize/serialize.js"

// Import from bb-rn.js
import { BarretenbergSyncTest } from "bb-rn"

let bbApi: BarretenbergSyncTest | null = null

async function getBBApi(): Promise<BarretenbergSyncTest> {
  if (!bbApi) {
    bbApi = await BarretenbergSyncTest.initSingleton()
  }
  return bbApi
}

/**
 * Create a pedersen commitment (point) from an array of input fields.
 * Left pads any inputs less than 32 bytes.
 */
export async function pedersenCommit(input: Buffer[], offset = 0) {
  if (!input.every((i) => i.length <= 32)) {
    throw new Error("All Pedersen Commit input buffers must be <= 32 bytes.")
  }
  input = input.map((i) => (i.length < 32 ? Buffer.concat([Buffer.alloc(32 - i.length, 0), i]) : i))

  const api = await getBBApi()
  const point = api.pedersenCommit(
    input.map((i) => Fr.fromBuffer(i)),
    offset,
  )

  // Return as Buffer arrays
  return [Buffer.from(point.x.toBuffer()), Buffer.from(point.y.toBuffer())]
}

/**
 * Create a pedersen hash (field) from an array of input fields.
 * @param input - The input fieldables to hash.
 * @param index - The separator index to use for the hash.
 * @returns The pedersen hash.
 */
export async function pedersenHash(input: Fieldable[], index = 0): Promise<Fr> {
  const inputFields = serializeToFields(input)

  const api = await getBBApi()
  const hash = api.pedersenHash(inputFields, index)

  return hash
}

/**
 * Create a pedersen hash from an arbitrary length buffer.
 */
export async function pedersenHashBuffer(input: Buffer, index = 0) {
  const api = await getBBApi()
  const result = api.pedersenHashBuffer(new Uint8Array(input), index)

  return Buffer.from(result.toBuffer())
}
