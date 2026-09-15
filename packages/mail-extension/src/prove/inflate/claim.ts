/**
 * `InflateClaim`, on this side of the ABI, and the two commitments it carries.
 *
 * `fromPublicInputs` reads a link's public inputs back in the order
 * `invoice_escrow::attachment::unpack_inflate` reads them; `toPublicInputs` writes them back, and the
 * two must stay inverse for the same reason the body claim's must. `pageStreamCommit` and
 * `contentCommit` are `invoice_commit::page_stream_commit` and `content_absorb` from `CONTENT_SEED`,
 * so both seams a proof publishes can be held against the bytes before the escrow is asked to.
 * `decodedCommit` is the base64 leaf's `decoded_commit`, the body-window join.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { fieldToBool, fieldToU32, toField } from "../tree/field"

/** `invoice_commit::PACK_BYTES`: bytes one field carries. */
export const PACK_BYTES = 31

/** `invoice_commit::STREAM_WINDOW`: the base64 leaf's decoded window. */
export const STREAM_WINDOW = 4096

/** `invoice_commit::DECODED_TAG`, "b64d". */
export const DECODED_TAG = 0x62363464n

/**
 * `invoice_commit::PAGE_STREAM_WINDOW`: a page's compressed content stream, on both sides of the
 * objects/inflate seam.
 */
export const PAGE_STREAM_WINDOW = 12288

/** `invoice_commit::PAGE_STREAM_TAG`, "pgstr". */
export const PAGE_STREAM_TAG = 0x7067737472n

/** `invoice_commit::CONTENT_SEED`, "pdfcs": the state a page's content chain starts from. */
export const CONTENT_SEED = 0x7064666373n

/** `invoice_escrow::attachment::INFLATE_CLAIM_FIELDS`. */
export const INFLATE_CLAIM_FIELDS = 9

/** `inflate_bin::StreamSpan`: where the zlib stream sits in the decoded attachment. */
export interface StreamSpan {
  /** Offset of the stream's first byte. */
  offset: number
  /** Header, DEFLATE data and adler32, as the PDF's `/Length` delimits them. */
  len: number
}

/** `inflate_bin::chain::Cursor`: where a link leaves the walk. */
export interface Cursor {
  /** Plaintext bytes spelled so far. */
  pOff: number
  /** Bit the next token's code starts at; once a block's tokens are done, its end-of-block bit. */
  bit: number
  /** Header bit of the block the cursor stands in. */
  headerBit: number
}

export interface InflateClaim {
  /** `pageStreamCommit` over the compressed bytes at the span. */
  compressedCommit: string
  compressedOffset: number
  compressedLen: number
  /** `contentCommit` over the plaintext. */
  contentCommit: string
  /** The walk consumed the stream to its final end-of-block code. True of a chain's last link. */
  closed: boolean
  /** `keyCommitment` of the key the chain's links verify one another against. */
  linkKey: string
  exit: Cursor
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
    linkKey: toField(fields[5]!),
    exit: {
      pOff: fieldToU32(fields[6]!),
      bit: fieldToU32(fields[7]!),
      headerBit: fieldToU32(fields[8]!),
    },
  }
}

export function toPublicInputs(claim: InflateClaim): string[] {
  return [
    toField(claim.compressedCommit),
    toField(claim.compressedOffset),
    toField(claim.compressedLen),
    toField(claim.contentCommit),
    toField(claim.closed ? 1 : 0),
    toField(claim.linkKey),
    toField(claim.exit.pOff),
    toField(claim.exit.bit),
    toField(claim.exit.headerBit),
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

/** `invoice_commit::decoded_commit` over `bytes`, zero past its end. */
export function decodedCommit(bytes: Uint8Array, len: number): bigint {
  return windowCommit(DECODED_TAG, bytes, STREAM_WINDOW, len)
}

/** `invoice_commit::page_stream_commit` over `bytes`, zero past its end, as `c` is in the witness. */
export function pageStreamCommit(bytes: Uint8Array, len: number): bigint {
  return windowCommit(PAGE_STREAM_TAG, bytes, PAGE_STREAM_WINDOW, len)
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
