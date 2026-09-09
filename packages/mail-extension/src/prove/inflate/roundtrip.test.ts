import { deflateRawSync, deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { codeLengthRuns, encodeTrace } from "./encode"
import { expandTrace, outputLength } from "./expand"
import { InflateError, parseDeflate } from "./parse"
import type { InflateTrace } from "./trace"

/** The browser inflater the extension already reads PDF streams with, as the reference answer. */
async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  for (const format of ["deflate", "deflate-raw"] as const) {
    const stream = new DecompressionStream(format)
    const writer = stream.writable.getWriter()
    void writer.write(bytes).catch(() => {})
    void writer.close().catch(() => {})
    const chunks: Uint8Array[] = []
    const reader = stream.readable.getReader()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (value) chunks.push(value)
      }
    } catch {
      continue
    }
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.length
    }
    return out
  }
  throw new Error("DecompressionStream rejected the stream in both formats")
}

/**
 * Everything the circuit will be asked to believe, checked against something that already knows.
 *
 * The plaintext is checked twice on purpose: once from the parser, and once by walking the tokens
 * the way the circuit's output loop walks them, which is the loop most likely to be wrong.
 */
async function roundTrip(bytes: Uint8Array, label: string): Promise<InflateTrace> {
  const expected = await inflate(bytes)
  const trace = parseDeflate(bytes)
  expect(Array.from(trace.output), `${label}: parser output`).toEqual(Array.from(expected))
  expect(Array.from(expandTrace(trace)), `${label}: token expansion`).toEqual(Array.from(expected))
  expect(Array.from(encodeTrace(trace)), `${label}: re-encoded bits`).toEqual(Array.from(bytes))
  expect(outputLength(trace.tokens), `${label}: run total`).toBe(expected.length)
  for (const block of trace.blocks) {
    if (block.kind !== "dynamic") continue
    expect(codeLengthRuns(block), `${label}: block ${block.index} code lengths`).toBe(
      block.hlit + block.hdist,
    )
  }
  return trace
}

const SOURCES: [string, Buffer][] = [
  ["empty", Buffer.alloc(0)],
  ["one byte", Buffer.from("a")],
  ["one repeated byte", Buffer.alloc(600, 0x41)],
  ["invoice text", Buffer.from("Invoice total EUR 1.234,56 GBP 900.00\n".repeat(1200))],
  ["pdf operators", Buffer.from("BT /F1 12 Tf 72 720 Td (Total 1,234.56) Tj ET\n".repeat(400))],
  ["incompressible", incompressible(70000)],
  ["low entropy", patterned(120000)],
]

function incompressible(length: number): Buffer {
  const out = Buffer.alloc(length)
  let state = 0x12345678
  for (let i = 0; i < length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0
    out[i] = state >>> 24
  }
  return out
}

function patterned(length: number): Buffer {
  const out = Buffer.alloc(length)
  for (let i = 0; i < length; i++) out[i] = (i * 7) & 0x1f
  return out
}

/** Strategies 2, 3 and 4 are Huffman-only, RLE and fixed, which is how stored and fixed blocks arise. */
const SETTINGS = [
  ["level 0", { level: 0 }],
  ["level 1", { level: 1 }],
  ["level 6", { level: 6 }],
  ["level 9", { level: 9 }],
  ["huffman only", { strategy: 2 }],
  ["rle", { strategy: 3 }],
  ["fixed", { strategy: 4 }],
] as const

describe("round trip", () => {
  for (const [name, source] of SOURCES) {
    for (const [setting, options] of SETTINGS) {
      it(`${name}, ${setting}`, async () => {
        await roundTrip(new Uint8Array(deflateSync(source, options)), `${name} zlib`)
        await roundTrip(new Uint8Array(deflateRawSync(source, options)), `${name} raw`)
      })
    }
  }

  it("covers all three block types across the settings above", async () => {
    const kinds = new Set<string>()
    for (const [, source] of SOURCES) {
      for (const [, options] of SETTINGS) {
        const trace = await roundTrip(new Uint8Array(deflateSync(source, options)), "coverage")
        for (const block of trace.blocks) kinds.add(block.kind)
      }
    }
    expect([...kinds].sort()).toEqual(["dynamic", "fixed", "stored"])
  })

  it("reaches more than one block", () => {
    const trace = parseDeflate(new Uint8Array(deflateSync(incompressible(70000), { level: 0 })))
    expect(trace.blocks.length).toBeGreaterThan(1)
  })

  it("strips a zlib wrapper and keeps the adler32 out of the deflate range", () => {
    const bytes = new Uint8Array(deflateSync(Buffer.from("hello"), { level: 9 }))
    const trace = parseDeflate(bytes)
    expect(trace.startBit).toBe(16)
    expect(trace.endByte).toBe(bytes.length - 4)
  })

  it("treats a raw stream as starting at bit zero", () => {
    const bytes = new Uint8Array(deflateRawSync(Buffer.from("hello"), { level: 9 }))
    const trace = parseDeflate(bytes)
    expect(trace.startBit).toBe(0)
    expect(trace.endByte).toBe(bytes.length)
  })
})

describe("refusals", () => {
  it("refuses a reserved block type", () => {
    // BFINAL=1, BTYPE=11 in the low three bits of the first byte.
    expect(() => parseDeflate(Uint8Array.from([0b111, 0, 0, 0]))).toThrow(InflateError)
  })

  it("refuses a stored block whose NLEN does not complement LEN", () => {
    const bytes = new Uint8Array(deflateRawSync(Buffer.from("hi"), { level: 0 }))
    bytes[3] ^= 0xff
    expect(() => parseDeflate(bytes)).toThrow(InflateError)
  })

  it("refuses a truncated stream rather than inventing output", () => {
    const bytes = new Uint8Array(deflateRawSync(Buffer.alloc(4000, 0x41), { level: 9 }))
    expect(() => parseDeflate(bytes.subarray(0, bytes.length - 2))).toThrow()
  })

  it("refuses a stream whose pad bits are not zero", () => {
    const bytes = new Uint8Array(deflateRawSync(Buffer.from("hello"), { level: 9 }))
    bytes[bytes.length - 1] |= 0x80
    expect(() => parseDeflate(bytes)).toThrow(InflateError)
  })
})
