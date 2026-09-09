/** What the prover witnesses about one DEFLATE stream. */

export type BlockKind = "stored" | "fixed" | "dynamic"

/** One symbol of a dynamic block's code-length stream, which is itself Huffman coded. */
export interface CodeLengthToken {
  /** Code-length symbol, 0-18. 16, 17 and 18 repeat. */
  sym: number
  /** Extra-bit value the repeat symbols carry. Zero for 0-15. */
  extra: number
  /** Bit offset of this symbol's Huffman code. */
  bitOffset: number
  /** Entries of the combined literal-then-distance length array this token writes. */
  run: number
  /** The length value written, repeated `run` times. */
  value: number
  /** Index into that array of the first entry written. */
  outOffset: number
}

/**
 * One block, with its literal/length and distance tables already resolved.
 *
 * `litCodes` and `distCodes` are in wire order, least significant bit first, so a check compares
 * them against bits taken straight out of the stream.
 *
 * A stored block gets the identity table: eight bits per symbol, whose code is the symbol. That is
 * exactly how a raw byte sits on the wire, so the token check needs no stored-block case.
 */
export interface Block {
  index: number
  final: boolean
  kind: BlockKind
  /** Bit offset of BFINAL. */
  headerBit: number
  /** Bit offset of the first token. */
  dataBit: number
  /** Bit offset one past the block, which is the next block's `headerBit`. */
  endBit: number
  /** Bit offset of the end-of-block code. Equal to `endBit` for a stored block, which has none. */
  eobBit: number
  litLengths: number[]
  litCodes: number[]
  distLengths: number[]
  distCodes: number[]
  hlit: number
  hdist: number
  hclen: number
  /** Code-length code lengths in symbol order, not in the header's permuted order. */
  clLengths: number[]
  clTokens: CodeLengthToken[]
  /** Payload bytes of a stored block. */
  storedLength: number
  firstToken: number
  tokenCount: number
}

/**
 * One literal or one back-reference.
 *
 * End-of-block is not a token: it produces no output byte, and a token that produces none would
 * break the output loop's one-token-per-byte walk. `Block.eobBit` carries it instead.
 */
export interface Token {
  block: number
  /** Bit offset of the literal/length code. */
  bitOffset: number
  /** Literal/length symbol. Below 256 it is the literal itself. */
  sym: number
  /** Extra-bit value following a length symbol. */
  lenExtra: number
  /** Distance symbol, 0 for a literal. */
  distSym: number
  distExtra: number
  /** Bits this token spends: the codes and their extras. */
  bitWidth: number
  /** 1 for a literal, 3-258 for a match. */
  run: number
  /** 0 for a literal. */
  distance: number
  /** Output byte the token's first byte lands at. */
  outOffset: number
}

export interface InflateTrace {
  compressed: Uint8Array
  /** Bit offset of the first block's BFINAL. 16 when a zlib header was stripped. */
  startBit: number
  /** Bit offset one past the final block, before the pad bits. */
  endBit: number
  /** Byte offset one past the DEFLATE stream, so `startBit / 8` to here is all of it. */
  endByte: number
  output: Uint8Array
  blocks: Block[]
  tokens: Token[]
}
