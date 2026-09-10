/**
 * `InflateClaim`, on this side of the ABI, and the two commitments it carries.
 *
 * `fromPublicInputs` reads the inflate proof's public inputs back in the order
 * `invoice_escrow::attachment::unpack_inflate` reads them; `toPublicInputs` writes them back, and the
 * two must stay inverse for the same reason the body claim's must. `decodedCommit` and
 * `contentCommit` are `invoice_commit::decoded_commit` and `content_absorb` from `CONTENT_SEED`, so
 * both seams a proof publishes can be held against the bytes before the escrow is asked to.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { fieldToBool, fieldToU32, toField } from "../tree/field"

/** `invoice_commit::PACK_BYTES`: bytes one field carries. */
export const PACK_BYTES = 31

/** `invoice_commit::STREAM_WINDOW`: the decoded window's width, on both sides of the seam. */
export const STREAM_WINDOW = 4096

/** `invoice_commit::DECODED_TAG`, "b64d". */
export const DECODED_TAG = 0x62363464n

/** `invoice_commit::CONTENT_SEED`, "pdfcs": the state a page's content chain starts from. */
export const CONTENT_SEED = 0x7064666373n

/** `invoice_escrow::attachment::INFLATE_CLAIM_FIELDS`. */
export const INFLATE_CLAIM_FIELDS = 5

/** `inflate_bin::StreamSpan`: where the zlib stream sits in the decoded attachment. */
export interface StreamSpan {
  /** Offset of the stream's first byte. */
  offset: number
  /** Header, DEFLATE data and adler32, as the PDF's `/Length` delimits them. */
  len: number
}

export interface InflateClaim {
  /** `decodedCommit` over the compressed bytes at the span. */
  compressedCommit: string
  compressedOffset: number
  compressedLen: number
  /** `contentCommit` over the plaintext. */
  contentCommit: string
  /** The walk consumed the stream to its final end-of-block code. Always true of a proof. */
  closed: boolean
}

export function fromPublicInputs(fields: readonly string[]): InflateClaim {
  if (fields.length !== INFLATE_CLAIM_FIELDS) {
    throw new Error(
      `inflate claim has ${fields.length} public inputs, expected ${INFLATE_CLAIM_FIELDS}`,
    )
  }
  return {
    compressedCommit: toField(fields[0]!),
    compressedOffset: fieldToU32(fields[1]!),
    compressedLen: fieldToU32(fields[2]!),
    contentCommit: toField(fields[3]!),
    closed: fieldToBool(fields[4]!),
  }
}

export function toPublicInputs(claim: InflateClaim): string[] {
  return [
    toField(claim.compressedCommit),
    toField(claim.compressedOffset),
    toField(claim.compressedLen),
    toField(claim.contentCommit),
    toField(claim.closed ? 1 : 0),
  ]
}

/**
 * `invoice_commit::window_commit`: the tag, the length, then every pack of the window whether or not
 * `len` reaches it. Bytes past `bytes.length` are zero, which is what the circuit's sealed window
 * holds there.
 */
export function windowCommit(tag: bigint, bytes: Uint8Array, width: number, len: number): bigint {
  if (bytes.length > width)
    throw new Error(`${bytes.length} bytes do not fit a ${width}-byte window`)
  if (len > width) throw new Error(`length ${len} exceeds the ${width}-byte window`)
  const packed: bigint[] = [tag, BigInt(len)]
  for (let from = 0; from < width; from += PACK_BYTES) packed.push(pack(bytes, from, PACK_BYTES))
  return poseidon2Hash(packed)
}

/** `invoice_commit::decoded_commit` over `bytes`, zero past its end, as `c` is in the witness. */
export function decodedCommit(bytes: Uint8Array, len: number): bigint {
  return windowCommit(DECODED_TAG, bytes, STREAM_WINDOW, len)
}

/**
 * `invoice_commit::content_absorb`: `bytes[0, len)` into `state`, a pack at a time, each with its own
 * length. A short pack is packed high with a zero tail, so absorbing in parts cut on pack boundaries
 * reaches the state one absorb over the whole reaches.
 */
export function contentAbsorb(state: bigint, bytes: Uint8Array, len = bytes.length): bigint {
  if (len > bytes.length) throw new Error(`length ${len} exceeds the ${bytes.length} bytes given`)
  let s = state
  for (let from = 0; from < len; from += PACK_BYTES) {
    const packLen = Math.min(PACK_BYTES, len - from)
    s = poseidon2Hash([s, pack(bytes, from, packLen), BigInt(packLen)])
  }
  return s
}

/** The content chain's final state over a whole plaintext: `content_absorb(CONTENT_SEED, p, p_len)`. */
export function contentCommit(plaintext: Uint8Array): bigint {
  return contentAbsorb(CONTENT_SEED, plaintext)
}

/** `PACK_BYTES` bytes from `from`, big-endian, with everything from `live` on and past the end zero. */
function pack(bytes: Uint8Array, from: number, live: number): bigint {
  let acc = 0n
  for (let j = 0; j < PACK_BYTES; j++) {
    const k = from + j
    acc = acc * 256n + BigInt(j < live && k < bytes.length ? bytes[k]! : 0)
  }
  return acc
}
