import { constants, createDeflateRaw, deflateRawSync, deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"

import { toField } from "../tree/field"
import { fromPublicInputs, toPublicInputs } from "./claim"
import {
  claimInputs,
  expectedClaim,
  LINK_BOUNDS,
  linkWitness,
  planLinks,
  type LinkBounds,
} from "./chain"
import { outputLength } from "./expand"
import { parseDeflate } from "./parse"
import type { InflateTrace } from "./trace"
import { TooLargeError } from "./witness"

/** Deflate `chunks` with a sync flush between them, which writes an empty stored block. */
function flushed(chunks: Buffer[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const deflate = createDeflateRaw({ level: 9 })
    const out: Buffer[] = []
    deflate.on("data", (chunk) => out.push(chunk))
    deflate.on("end", () => resolve(Buffer.concat(out)))
    deflate.on("error", reject)
    for (const chunk of chunks.slice(0, -1)) {
      deflate.write(chunk)
      deflate.flush(constants.Z_SYNC_FLUSH)
    }
    deflate.end(chunks[chunks.length - 1])
  })
}

const rows = (n: number, tag: string) =>
  Array.from(
    { length: n },
    (_, i) => `Row ${i + 1}: unit ${tag}${(i * 37) % 101} qty ${i % 7} at 0.${(i * 13) % 100}`,
  ).join("\n")

const oneBlock = () =>
  parseDeflate(new Uint8Array(deflateSync(Buffer.from(rows(60, "A"), "latin1"), { level: 9 })))

const small = (over: Partial<LinkBounds>): LinkBounds => ({
  ...LINK_BOUNDS,
  compressed: 4096,
  plaintext: 8192,
  tokens: 64,
  bytes: 512,
  ...over,
})

/** What every chain must satisfy, whatever the bounds cut it at. */
function assertChain(trace: InflateTrace, bounds: LinkBounds) {
  const links = planLinks(trace, bounds)
  expect(links.length).toBeGreaterThan(0)
  expect(links[0]!.from).toBe(0)
  expect(links[0]!.entryBlock).toBe(0)
  expect(links.at(-1)!.to).toBe(trace.tokens.length)
  expect(links.at(-1)!.finish).toBe(true)
  expect(links.at(-1)!.exit.pOff).toBe(outputLength(trace.tokens))
  let pOff = 0
  for (const [i, link] of links.entries()) {
    expect(link.finish).toBe(i === links.length - 1)
    if (i > 0) {
      const last = links[i - 1]!
      expect(link.from).toBe(last.to)
      expect(link.entryBlock).toBe(last.entryBlock + last.blocks - 1)
    }
    expect(link.to - link.from).toBeLessThan(bounds.tokens)
    expect(link.blocks).toBeLessThanOrEqual(bounds.blocks)
    const tokens = trace.tokens.slice(link.from, link.to)
    const bytes = outputLength(tokens)
    expect(bytes).toBeLessThanOrEqual(bounds.bytes)
    for (const token of tokens) {
      expect(token.block).toBeGreaterThanOrEqual(link.entryBlock)
      expect(token.block).toBeLessThan(link.entryBlock + link.blocks)
    }
    pOff += bytes
    expect(link.exit.pOff).toBe(pOff)
    const exitBlock = link.entryBlock + link.blocks - 1
    expect(link.exit.headerBit).toBe(trace.blocks[exitBlock]!.headerBit)
    if (link.advance > 0) {
      expect(link.exit.bit).toBe(trace.blocks[exitBlock]!.eobBit)
      for (let b = exitBlock - link.advance + 1; b <= exitBlock; b++) {
        expect(trace.blocks[b]!.tokenCount).toBe(0)
      }
    } else if (tokens.length > 0) {
      const last = tokens.at(-1)!
      expect(link.exit.bit).toBe(last.bitOffset + last.bitWidth)
    }
    const witness = linkWitness(trace, link, bounds)
    expect(witness.n_tokens).toBe(tokens.length)
    expect(witness.tok_block.slice(0, tokens.length)).toEqual(
      tokens.map((t) => t.block - link.entryBlock),
    )
    expect(witness.blocks).toHaveLength(bounds.blocks)
    expect(witness.n_blocks).toBe(link.blocks)
  }
  return links
}

describe("the chain planner", () => {
  it("takes a small stream as one finishing link", () => {
    const trace = oneBlock()
    const links = assertChain(trace, LINK_BOUNDS)
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ from: 0, to: trace.tokens.length, blocks: 1, advance: 0 })
    expect(links[0]!.exit.bit).toBe(trace.blocks[0]!.eobBit)
  })

  it("cuts on the token bound, keeping the padding slot", () => {
    const trace = oneBlock()
    const links = assertChain(trace, small({ bytes: 100000 }))
    expect(links.length).toBe(Math.ceil(trace.tokens.length / 63))
    for (const link of links.slice(0, -1)) expect(link.to - link.from).toBe(63)
  })

  it("cuts on the byte bound", () => {
    const trace = oneBlock()
    const links = assertChain(trace, small({ tokens: 100000 }))
    expect(links.length).toBeGreaterThan(1)
    for (const link of links.slice(0, -1)) {
      const next = trace.tokens[link.to]!
      expect(outputLength(trace.tokens.slice(link.from, link.to)) + next.run).toBeGreaterThan(512)
    }
  })

  it("crosses a flush's empty block by advancing over it, whatever the slots", async () => {
    const trace = parseDeflate(
      new Uint8Array(
        await flushed([Buffer.from(rows(30, "B"), "latin1"), Buffer.from(rows(20, "C"), "latin1")]),
      ),
    )
    expect(trace.blocks.map((b) => b.tokenCount === 0)).toEqual([false, true, false])
    // The first link ends on block 0 and advances over the empty one; the next enters there and
    // opens the final block. A third slot changes nothing: the walk steps one block at a time.
    for (const blocks of [2, 3]) {
      const links = assertChain(trace, small({ tokens: 100000, bytes: 100000, blocks }))
      expect(links.map((l) => [l.entryBlock, l.blocks, l.advance, l.to - l.from])).toEqual([
        [0, 2, 1, trace.blocks[0]!.tokenCount],
        [1, 2, 0, trace.blocks[2]!.tokenCount],
      ])
    }
  })

  it("advances over a trailing empty block to finish", async () => {
    // A sync flush, then a bare final fixed block: BFINAL 1, BTYPE 01, the seven-bit end-of-block.
    const flushedOpen = deflateRawSync(Buffer.from(rows(30, "D"), "latin1"), {
      level: 9,
      finishFlush: constants.Z_SYNC_FLUSH,
    })
    const trace = parseDeflate(new Uint8Array(Buffer.concat([flushedOpen, Buffer.from([3, 0])])))
    expect(trace.blocks.map((b) => [b.tokenCount === 0, b.final])).toEqual([
      [false, false],
      [true, false],
      [true, true],
    ])
    const links = assertChain(trace, small({ tokens: 100000, bytes: 100000 }))
    expect(links.map((l) => [l.entryBlock, l.blocks, l.advance])).toEqual([
      [0, 2, 1],
      [1, 2, 1],
    ])
    expect(links.at(-1)!.exit.headerBit).toBe(trace.blocks[2]!.headerBit)
  })

  it("refuses a stream wider than a link's arrays rather than cutting it", () => {
    const trace = oneBlock()
    expect(() => planLinks(trace, small({ compressed: 16 }))).toThrow(TooLargeError)
    expect(() => planLinks(trace, small({ plaintext: 16 }))).toThrow(/plaintext/)
    expect(() => planLinks(trace, small({ bytes: 2 }))).toThrow(/does not fit a link/)
  })

  it("plans the same claim the circuit publishes for each link", () => {
    const trace = oneBlock()
    const span = { offset: 1005, len: trace.compressed.length }
    const key = toField(77n)
    for (const link of planLinks(trace, small({}))) {
      const claim = expectedClaim(trace, span, link, key)
      expect(fromPublicInputs(toPublicInputs(claim))).toEqual(claim)
      expect(claimInputs(claim)).toMatchObject({
        closed: link.finish,
        link_key: key,
        p_out: link.exit.pOff,
        bit_out: link.exit.bit,
        header_bit_out: link.exit.headerBit,
      })
    }
  })
})
