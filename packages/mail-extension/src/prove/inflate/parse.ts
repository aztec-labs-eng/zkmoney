/**
 * Read a DEFLATE stream into the trace a proof witnesses.
 *
 * This is the only place that parses bits. The circuit never does: it is handed the trace and
 * checks that re-encoding it reproduces the stream, which is sound because a prefix code is
 * injective. So a bug here cannot forge a proof, it can only fail to produce one.
 */

import { BitReader } from "./bits"
import {
  buildCodes,
  CL_ORDER,
  CL_REPEAT_BASE,
  CL_REPEAT_EXTRA,
  CL_SYMBOLS,
  DIST_BASE,
  DIST_EXTRA,
  DIST_SYMBOLS,
  fixedDistLengths,
  fixedLitLengths,
  LENGTH_BASE,
  LENGTH_EXTRA,
  LIT_SYMBOLS,
  MAX_CODE_BITS,
  type CodeTable,
} from "./tables"
import type { Block, CodeLengthToken, InflateTrace, Token } from "./trace"

export class InflateError extends Error {}

/** Decodes one canonical Huffman symbol per call, by the counting walk RFC 1951 describes. */
class Decoder {
  private readonly count = new Array<number>(MAX_CODE_BITS + 1).fill(0)
  private readonly sorted: number[] = []

  constructor(lengths: readonly number[]) {
    for (const length of lengths) if (length > 0) this.count[length]!++
    const offsets = new Array<number>(MAX_CODE_BITS + 2).fill(0)
    for (let bits = 1; bits <= MAX_CODE_BITS; bits++) {
      offsets[bits + 1] = offsets[bits]! + this.count[bits]!
    }
    this.sorted.length = offsets[MAX_CODE_BITS + 1]!
    for (let symbol = 0; symbol < lengths.length; symbol++) {
      const length = lengths[symbol]!
      if (length > 0) this.sorted[offsets[length]!++] = symbol
    }
  }

  decode(reader: BitReader): number {
    let code = 0
    let first = 0
    let index = 0
    for (let bits = 1; bits <= MAX_CODE_BITS; bits++) {
      code |= reader.read(1)
      const count = this.count[bits]!
      if (code - first < count) return this.sorted[index + (code - first)]!
      index += count
      first = (first + count) << 1
      code <<= 1
    }
    throw new InflateError("no code shorter than 15 bits matched")
  }
}

/** Eight-bit codes whose value is the symbol, which is how a stored block's bytes sit on the wire. */
function identityTable(): CodeTable {
  const lengths = new Array<number>(LIT_SYMBOLS).fill(0)
  const codes = new Array<number>(LIT_SYMBOLS).fill(0)
  for (let symbol = 0; symbol < 256; symbol++) {
    lengths[symbol] = 8
    codes[symbol] = symbol
  }
  return { lengths, codes, reversed: codes }
}

function require(condition: boolean, message: string): asserts condition {
  if (!condition) throw new InflateError(message)
}

/**
 * Strip a zlib wrapper if there is one.
 *
 * Returns the bit the first block starts at and the byte one past the DEFLATE stream. A wrapped
 * stream keeps its four-byte adler32 out of the deflate range; a raw one runs to the last byte.
 */
function frame(bytes: Uint8Array): { startBit: number; endByte: number } {
  if (bytes.length >= 2) {
    const cmf = bytes[0]!
    const flg = bytes[1]!
    const wrapped = (cmf & 0x0f) === 8 && (cmf * 256 + flg) % 31 === 0 && (flg & 0x20) === 0
    if (wrapped && bytes.length >= 6) return { startBit: 16, endByte: bytes.length - 4 }
  }
  return { startBit: 0, endByte: bytes.length }
}

export function parseDeflate(bytes: Uint8Array): InflateTrace {
  const { startBit, endByte } = frame(bytes)
  const reader = new BitReader(bytes.subarray(0, endByte))
  reader.position = startBit

  const blocks: Block[] = []
  const tokens: Token[] = []
  const output: number[] = []

  let final = false
  while (!final) {
    require(blocks.length < 4096, "absurd block count")
    const block = readBlock(reader, blocks.length, tokens, output)
    blocks.push(block)
    final = block.final
  }

  const endBit = reader.position
  const padded = (endBit + 7) & ~7
  for (let p = endBit; p < padded; p++) require(reader.bit(p) === 0, "pad bits are not zero")
  require(padded === endByte * 8, `stream ends at bit ${endBit}, not in byte ${endByte - 1}`)

  return {
    compressed: bytes,
    startBit,
    endBit,
    endByte,
    output: Uint8Array.from(output),
    blocks,
    tokens,
  }
}

function readBlock(reader: BitReader, index: number, tokens: Token[], output: number[]): Block {
  const headerBit = reader.position
  const final = reader.read(1) === 1
  const btype = reader.read(2)
  require(btype !== 3, "reserved block type")

  const block: Block = {
    index,
    final,
    kind: btype === 0 ? "stored" : btype === 1 ? "fixed" : "dynamic",
    headerBit,
    dataBit: 0,
    endBit: 0,
    eobBit: 0,
    litLengths: [],
    litCodes: [],
    distLengths: [],
    distCodes: [],
    hlit: 0,
    hdist: 0,
    hclen: 0,
    clLengths: new Array<number>(CL_SYMBOLS).fill(0),
    clTokens: [],
    storedLength: 0,
    firstToken: tokens.length,
    tokenCount: 0,
  }

  if (btype === 0) return readStored(reader, block, tokens, output)

  const table = btype === 1 ? fixedTables(block) : dynamicTables(reader, block)

  block.dataBit = reader.position
  readTokens(reader, block, table.lit, table.dist, tokens, output)
  return block
}

function readStored(reader: BitReader, block: Block, tokens: Token[], output: number[]): Block {
  reader.alignToByte()
  const length = reader.read(16)
  const complement = reader.read(16)
  require((length ^ 0xffff) === complement, "stored block LEN and NLEN disagree")

  const identity = identityTable()
  block.litLengths = identity.lengths
  block.litCodes = identity.reversed
  block.distLengths = new Array<number>(DIST_SYMBOLS).fill(0)
  block.distCodes = new Array<number>(DIST_SYMBOLS).fill(0)
  block.storedLength = length
  block.dataBit = reader.position

  for (let i = 0; i < length; i++) {
    const bitOffset = reader.position
    const byte = reader.read(8)
    tokens.push({
      block: block.index,
      bitOffset,
      sym: byte,
      lenExtra: 0,
      distSym: 0,
      distExtra: 0,
      bitWidth: 8,
      run: 1,
      distance: 0,
      outOffset: output.length,
    })
    output.push(byte)
  }
  block.tokenCount = length
  block.endBit = reader.position
  block.eobBit = reader.position
  return block
}

interface Tables {
  lit: CodeTable
  dist: CodeTable
}

function fixedTables(block: Block): Tables {
  const lit = buildCodes(fixedLitLengths())
  const dist = buildCodes(fixedDistLengths())
  require(lit !== null && dist !== null, "fixed tables are malformed")
  block.litLengths = lit.lengths
  block.litCodes = lit.reversed
  block.distLengths = dist.lengths
  block.distCodes = dist.reversed
  return { lit, dist }
}

function dynamicTables(reader: BitReader, block: Block): Tables {
  block.hlit = reader.read(5) + 257
  block.hdist = reader.read(5) + 1
  block.hclen = reader.read(4) + 4
  require(block.hlit <= 286 && block.hdist <= 30, "header claims too many symbols")

  for (let i = 0; i < block.hclen; i++) block.clLengths[CL_ORDER[i]!] = reader.read(3)
  const cl = buildCodes(block.clLengths)
  require(cl !== null, "code-length code is not a prefix code")

  const total = block.hlit + block.hdist
  const lengths = new Array<number>(total).fill(0)
  const decoder = new Decoder(block.clLengths)
  let written = 0
  while (written < total) {
    const bitOffset = reader.position
    const sym = decoder.decode(reader)
    let extra = 0
    let run = 1
    let value: number
    if (sym < 16) {
      value = sym
    } else {
      const width = CL_REPEAT_EXTRA[sym - 16]!
      extra = reader.read(width)
      run = CL_REPEAT_BASE[sym - 16]! + extra
      require(sym !== 16 || written > 0, "repeat-previous with nothing to repeat")
      value = sym === 16 ? lengths[written - 1]! : 0
    }
    require(written + run <= total, "code lengths overrun the alphabet")
    for (let i = 0; i < run; i++) lengths[written + i] = value
    block.clTokens.push({ sym, extra, bitOffset, run, value, outOffset: written })
    written += run
  }

  const litLengths = lengths.slice(0, block.hlit)
  const distLengths = lengths.slice(block.hlit)
  while (litLengths.length < LIT_SYMBOLS) litLengths.push(0)
  while (distLengths.length < DIST_SYMBOLS) distLengths.push(0)

  const lit = buildCodes(litLengths)
  const dist = buildCodes(distLengths)
  require(lit !== null, "literal/length code is not a prefix code")
  require(dist !== null, "distance code is not a prefix code")
  block.litLengths = lit.lengths
  block.litCodes = lit.reversed
  block.distLengths = dist.lengths
  block.distCodes = dist.reversed
  return { lit, dist }
}

function readTokens(
  reader: BitReader,
  block: Block,
  lit: CodeTable,
  dist: CodeTable,
  tokens: Token[],
  output: number[],
): void {
  const litDecoder = new Decoder(lit.lengths)
  const distDecoder = new Decoder(dist.lengths)

  for (;;) {
    const bitOffset = reader.position
    const sym = litDecoder.decode(reader)
    if (sym === 256) {
      block.eobBit = bitOffset
      block.endBit = reader.position
      block.tokenCount = tokens.length - block.firstToken
      return
    }
    require(sym <= 285, "length symbol 286 or 287 is never legal")

    if (sym < 256) {
      tokens.push({
        block: block.index,
        bitOffset,
        sym,
        lenExtra: 0,
        distSym: 0,
        distExtra: 0,
        bitWidth: lit.lengths[sym]!,
        run: 1,
        distance: 0,
        outOffset: output.length,
      })
      output.push(sym)
      continue
    }

    const lenExtraBits = LENGTH_EXTRA[sym - 257]!
    const lenExtra = reader.read(lenExtraBits)
    const run = LENGTH_BASE[sym - 257]! + lenExtra
    const distSym = distDecoder.decode(reader)
    require(distSym < 30, "distance symbol 30 or 31 is never legal")
    const distExtraBits = DIST_EXTRA[distSym]!
    const distExtra = reader.read(distExtraBits)
    const distance = DIST_BASE[distSym]! + distExtra
    require(distance <= output.length, "back-reference reaches before the output")

    tokens.push({
      block: block.index,
      bitOffset,
      sym,
      lenExtra,
      distSym,
      distExtra,
      bitWidth: lit.lengths[sym]! + lenExtraBits + dist.lengths[distSym]! + distExtraBits,
      run,
      distance,
      outOffset: output.length,
    })
    for (let i = 0; i < run; i++) output.push(output[output.length - distance]!)
  }
}
