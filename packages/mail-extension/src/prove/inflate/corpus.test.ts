import { existsSync, readdirSync, readFileSync } from "node:fs"
import { inflateRawSync, inflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { encodeTrace } from "./encode"
import { expandTrace } from "./expand"
import { parseDeflate } from "./parse"

/**
 * The real invoice PDFs, which carry real bank details and are gitignored. They are read as input
 * and nothing from them is asserted on, so the suite skips rather than fails without them.
 */
const CORPUS = new URL("../../../test/corpus/invoices/", import.meta.url).pathname

/** Every `stream ... endstream` payload that inflates, which is every FlateDecode stream. */
function flateStreams(pdf: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  const buffer = Buffer.from(pdf)
  const open = Buffer.from("stream")
  const close = Buffer.from("endstream")
  let cursor = 0
  for (;;) {
    const found = buffer.indexOf(open, cursor)
    if (found < 0) return out
    let start = found + open.length
    if (buffer[start] === 0x0d) start++
    if (buffer[start] === 0x0a) start++
    const closed = buffer.indexOf(close, start)
    if (closed < 0) return out
    let end = closed
    if (buffer[end - 1] === 0x0a) end--
    if (buffer[end - 1] === 0x0d) end--
    const raw = buffer.subarray(start, end)
    if (raw.length > 0 && inflates(raw)) out.push(new Uint8Array(raw))
    cursor = closed + close.length
  }
}

function inflates(bytes: Buffer): boolean {
  try {
    inflateSync(bytes)
    return true
  } catch {
    /* fall through to raw */
  }
  try {
    inflateRawSync(bytes)
    return true
  } catch {
    return false
  }
}

const pdfs = existsSync(CORPUS) ? readdirSync(CORPUS).filter((f) => f.endsWith(".pdf")) : []

describe.skipIf(pdfs.length === 0)("real invoice PDFs", () => {
  it("round-trips every flate stream in the corpus", () => {
    let streams = 0
    for (const pdf of pdfs) {
      for (const bytes of flateStreams(new Uint8Array(readFileSync(CORPUS + pdf)))) {
        const trace = parseDeflate(bytes)
        const reference = new Uint8Array(
          trace.startBit === 16 ? inflateSync(bytes) : inflateRawSync(bytes),
        )
        expect(trace.output, `${pdf} stream ${streams}`).toEqual(reference)
        expect(expandTrace(trace), `${pdf} stream ${streams} expansion`).toEqual(reference)
        expect(encodeTrace(trace), `${pdf} stream ${streams} re-encode`).toEqual(bytes)
        streams++
      }
    }
    expect(streams).toBeGreaterThan(0)
  })
})
