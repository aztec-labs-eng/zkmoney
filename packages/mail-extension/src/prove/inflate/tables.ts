/** RFC 1951 fixed tables and the canonical code construction of section 3.2.2. */

/** Literal/length alphabet: 0-255 literals, 256 end-of-block, 257-285 lengths. */
export const LIT_SYMBOLS = 288

/** Distance alphabet. 30 and 31 are in the fixed table but never legal. */
export const DIST_SYMBOLS = 32

/** Code-length alphabet used by a dynamic block's header. */
export const CL_SYMBOLS = 19

/** No DEFLATE code may be longer than this. */
export const MAX_CODE_BITS = 15

/** Longest run one length/distance pair can copy. */
export const MAX_RUN = 258

/** The order the header writes code-length code lengths in, so unused tails cost nothing. */
export const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15] as const

/** Extra-bit widths for length symbols 257-285, indexed from 257. */
export const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
] as const

/** Run length each length symbol starts at, indexed from 257. */
export const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
] as const

/** Extra-bit widths for distance symbols 0-29. */
export const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
] as const

/** Distance each distance symbol starts at. */
export const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
] as const

/** Extra-bit widths for the three repeat symbols, indexed from 16. */
export const CL_REPEAT_EXTRA = [2, 3, 7] as const

/** Shortest run each repeat symbol stands for, indexed from 16. */
export const CL_REPEAT_BASE = [3, 3, 11] as const

/** Code lengths of the BTYPE=01 literal/length alphabet. */
export function fixedLitLengths(): number[] {
  const lengths = new Array<number>(LIT_SYMBOLS)
  for (let i = 0; i < LIT_SYMBOLS; i++) {
    lengths[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8
  }
  return lengths
}

/** Code lengths of the BTYPE=01 distance alphabet. */
export function fixedDistLengths(): number[] {
  return new Array<number>(DIST_SYMBOLS).fill(5)
}

/**
 * A Huffman code table in the two forms the checks need.
 *
 * `codes` is the RFC's value, most significant bit first. `reversed` is that value with its
 * `lengths[symbol]` bits flipped end for end, which is what a DEFLATE stream reads out of the wire
 * when bits are taken least significant first. The circuit only ever compares against `reversed`.
 */
export interface CodeTable {
  lengths: number[]
  codes: number[]
  reversed: number[]
}

/** Reverse the low `width` bits of `value`. */
export function reverseBits(value: number, width: number): number {
  let out = 0
  for (let i = 0; i < width; i++) out |= ((value >>> i) & 1) << (width - 1 - i)
  return out >>> 0
}

/**
 * Canonical Huffman codes from code lengths, RFC 1951 3.2.2.
 *
 * Returns null when the lengths are not a valid prefix code: over-subscribed at some length, or
 * left incomplete with more than one used symbol. A single one-bit symbol is accepted because zlib
 * emits it for a block with exactly one distance.
 */
export function buildCodes(lengths: readonly number[]): CodeTable | null {
  const count = new Array<number>(MAX_CODE_BITS + 1).fill(0)
  let used = 0
  for (const length of lengths) {
    if (length < 0 || length > MAX_CODE_BITS) return null
    if (length > 0) {
      count[length]!++
      used++
    }
  }

  const next = new Array<number>(MAX_CODE_BITS + 2).fill(0)
  let code = 0
  let left = 1
  for (let bits = 1; bits <= MAX_CODE_BITS; bits++) {
    code = (code + count[bits - 1]!) << 1
    next[bits] = code
    left = (left << 1) - count[bits]!
    if (left < 0) return null
  }
  if (left !== 0 && used > 1) return null

  const codes = new Array<number>(lengths.length).fill(0)
  const reversed = new Array<number>(lengths.length).fill(0)
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol]!
    if (length === 0) continue
    const value = next[length]!++
    codes[symbol] = value
    reversed[symbol] = reverseBits(value, length)
  }
  return { lengths: [...lengths], codes, reversed }
}
