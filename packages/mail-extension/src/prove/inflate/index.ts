/**
 * Prove a PDF stream's DEFLATE decompression by proving its compression instead.
 *
 * Deciding what a stream inflates to means parsing bits, and bit parsing in a circuit is a search:
 * a Huffman code's length is not known until it has been read. Compression is the cheap direction.
 * The prover hands over the token stream, the circuit checks that expanding it gives the claimed
 * plaintext and that re-encoding it gives the signed compressed bytes, and neither check parses
 * anything. A prefix code is injective, so the only token stream that re-encodes to the stream is
 * the one an inflater would have decoded, which makes the checks equivalent to decompression.
 *
 * This module is the prover's half: it parses the stream once, in TypeScript, cuts the tokens into
 * the links one circuit holds, and packs each into the circuit's witness. A bug here can only fail
 * to produce a proof, never forge one.
 */

export { BitReader, BitWriter } from "./bits"
export {
  claimInputs,
  expectedClaim,
  LINK_BOUNDS,
  linkInputs,
  linkWitness,
  planLinks,
  proveChain,
  type ChainProof,
  type Link,
  type LinkBounds,
} from "./chain"
export { encodeTrace } from "./encode"
export { expandTokens, expandTrace, outputLength } from "./expand"
export { InflateError, parseDeflate } from "./parse"
export {
  buildCodes,
  DIST_BASE,
  DIST_EXTRA,
  LENGTH_BASE,
  LENGTH_EXTRA,
  reverseBits,
  type CodeTable,
} from "./tables"
export type { Block, BlockKind, CodeLengthToken, InflateTrace, Token } from "./trace"
export {
  inflateInputs,
  proverToml,
  TooLargeError,
  type InflateBounds,
  type InflateInputs,
} from "./witness"
