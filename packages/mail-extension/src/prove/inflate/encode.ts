/**
 * Write a trace back out as DEFLATE bits.
 *
 * The circuit does this one field at a time against the real stream instead of building a stream to
 * compare. Doing it here as a whole-stream rebuild is the differential check: if these bits are the
 * stream, the circuit's per-field checks are checking the right fields at the right offsets.
 */

import { BitWriter } from "./bits"
import {
  buildCodes,
  CL_ORDER,
  CL_REPEAT_BASE,
  CL_REPEAT_EXTRA,
  DIST_EXTRA,
  LENGTH_EXTRA,
} from "./tables"
import type { Block, InflateTrace } from "./trace"

export function encodeTrace(trace: InflateTrace): Uint8Array {
  const writer = new BitWriter()
  for (let i = 0; i < trace.startBit; i++)
    writer.writeBit((trace.compressed[i >>> 3]! >>> (i & 7)) & 1)

  for (const block of trace.blocks) {
    if (writer.position !== block.headerBit) {
      throw new RangeError(
        `block ${block.index} starts at ${writer.position}, not ${block.headerBit}`,
      )
    }
    writer.write(block.final ? 1 : 0, 1)
    writer.write(block.kind === "stored" ? 0 : block.kind === "fixed" ? 1 : 2, 2)
    if (block.kind === "stored") encodeStored(writer, block, trace)
    else encodeHuffman(writer, block, trace)
    if (writer.position !== block.endBit) {
      throw new RangeError(`block ${block.index} ends at ${writer.position}, not ${block.endBit}`)
    }
  }

  writer.alignToByte()
  const bits = writer.finish()
  const out = new Uint8Array(trace.compressed.length)
  out.set(bits.subarray(0, trace.endByte))
  out.set(trace.compressed.subarray(trace.endByte), trace.endByte)
  return out
}

function encodeStored(writer: BitWriter, block: Block, trace: InflateTrace): void {
  writer.alignToByte()
  writer.write(block.storedLength, 16)
  writer.write(block.storedLength ^ 0xffff, 16)
  for (let i = 0; i < block.tokenCount; i++) {
    writer.write(trace.tokens[block.firstToken + i]!.sym, 8)
  }
}

function encodeHuffman(writer: BitWriter, block: Block, trace: InflateTrace): void {
  if (block.kind === "dynamic") {
    writer.write(block.hlit - 257, 5)
    writer.write(block.hdist - 1, 5)
    writer.write(block.hclen - 4, 4)
    for (let i = 0; i < block.hclen; i++) writer.write(block.clLengths[CL_ORDER[i]!]!, 3)

    const cl = buildCodes(block.clLengths)
    if (!cl) throw new RangeError(`block ${block.index} has a malformed code-length code`)
    for (const token of block.clTokens) {
      if (writer.position !== token.bitOffset) {
        throw new RangeError(`code-length token at ${writer.position}, not ${token.bitOffset}`)
      }
      writer.write(cl.reversed[token.sym]!, cl.lengths[token.sym]!)
      if (token.sym >= 16) writer.write(token.extra, CL_REPEAT_EXTRA[token.sym - 16]!)
    }
  }
  if (writer.position !== block.dataBit) {
    throw new RangeError(`block ${block.index} data at ${writer.position}, not ${block.dataBit}`)
  }

  for (let i = 0; i < block.tokenCount; i++) {
    const token = trace.tokens[block.firstToken + i]!
    if (writer.position !== token.bitOffset) {
      throw new RangeError(
        `token ${block.firstToken + i} at ${writer.position}, not ${token.bitOffset}`,
      )
    }
    writer.write(block.litCodes[token.sym]!, block.litLengths[token.sym]!)
    if (token.sym >= 257) {
      writer.write(token.lenExtra, LENGTH_EXTRA[token.sym - 257]!)
      writer.write(block.distCodes[token.distSym]!, block.distLengths[token.distSym]!)
      writer.write(token.distExtra, DIST_EXTRA[token.distSym]!)
    }
  }

  if (writer.position !== block.eobBit) {
    throw new RangeError(`end-of-block at ${writer.position}, not ${block.eobBit}`)
  }
  writer.write(block.litCodes[256]!, block.litLengths[256]!)
}

/** Sanity check the parser's repeat bookkeeping: the code-length runs must tile the alphabet. */
export function codeLengthRuns(block: Block): number {
  let total = 0
  for (const token of block.clTokens) {
    total += token.sym < 16 ? 1 : CL_REPEAT_BASE[token.sym - 16]! + token.extra
  }
  return total
}
