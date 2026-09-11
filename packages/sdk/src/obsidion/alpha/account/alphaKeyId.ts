import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"

/** `DOM_SEP__ALPHA_KEY_ID` in `contracts/alpha/lib/src/keys.nr`. Wider than a JS number, so it is prepended as a field. */
const DOM_SEP_ALPHA_KEY_ID = new Fr(0x414c5048415f4b4559n)

/** A 16-byte big-endian half of a coordinate, as `pack_bytes_to_field` folds it. */
function packHalf(bytes: Uint8Array, offset: number): Fr {
  return new Fr(BigInt(`0x${Buffer.from(bytes.subarray(offset, offset + 16)).toString("hex")}`))
}

/**
 * The slot key the alpha account stores a P-256 key under: `compute_key_id(x, y)` in the contract.
 * `pubkeyHex` is the 64-byte `x‖y` key, with or without a `0x` prefix.
 */
export async function alphaKeyId(pubkeyHex: string): Promise<Fr> {
  const raw = Buffer.from(pubkeyHex.replace(/^0x/i, ""), "hex")
  if (raw.length !== 64)
    throw new Error(`alphaKeyId: expected a 64-byte x||y key, got ${raw.length} bytes`)
  const x = raw.subarray(0, 32)
  const y = raw.subarray(32, 64)
  return poseidon2Hash([
    DOM_SEP_ALPHA_KEY_ID,
    packHalf(x, 0),
    packHalf(x, 16),
    packHalf(y, 0),
    packHalf(y, 16),
  ])
}
