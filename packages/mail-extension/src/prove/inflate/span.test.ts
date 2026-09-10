import { deflateSync } from "node:zlib"
import { describe, expect, it } from "vitest"
import { contentStreams } from "./span"

const CONTENT = (line: string) => `BT /F1 12 Tf 72 720 Td (${line}) Tj ET\n`

/**
 * A PDF of three pages, assembled by hand. The page tree lists the pages out of file order, page 0
 * has two content parts, and page 2 is compressed with a filter the proof does not take.
 */
function pdf(): { file: Uint8Array; raw: Buffer[] } {
  const raw = [
    deflateSync(Buffer.from(CONTENT("Account 12345678 sort code 20-00-00"))),
    deflateSync(Buffer.from(CONTENT("IBAN DE89370400440532013000"))),
    deflateSync(Buffer.from(CONTENT("Total due 1,200.00 GBP"))),
    Buffer.from("LZW bytes stand in here"),
  ]
  const stream = (dict: string, bytes: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${bytes.length} >>\nstream\n`),
      bytes,
      Buffer.from("\nendstream"),
    ])
  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [4 0 R 3 0 R 8 0 R] /Count 3 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /Contents [6 0 R 7 0 R] >>"),
    stream("/Filter /FlateDecode", raw[2]!),
    stream("/Filter /FlateDecode", raw[0]!),
    stream("/Filter /FlateDecode", raw[1]!),
    Buffer.from("<< /Type /Page /Parent 2 0 R /Contents 9 0 R >>"),
    stream("/Filter /LZWDecode", raw[3]!),
  ]
  const parts = [Buffer.from("%PDF-1.4\n")]
  objects.forEach((body, i) => {
    parts.push(Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from("\nendobj\n"))
  })
  parts.push(Buffer.from("trailer\n<< /Root 1 0 R >>\n%%EOF\n"))
  return { file: new Uint8Array(Buffer.concat(parts)), raw }
}

describe("content streams", () => {
  it("come out in page order, one span per part, at their offset in the file", async () => {
    const { file, raw } = pdf()
    const { streams, problems } = await contentStreams(file)
    expect(streams.map((s) => [s.page, s.part])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
    ])
    const expected = [raw[0]!, raw[1]!, raw[2]!]
    streams.forEach((stream, i) => {
      const bytes = expected[i]!
      expect(Buffer.from(stream.bytes).equals(bytes)).toBe(true)
      expect(stream.span).toEqual({ offset: Buffer.from(file).indexOf(bytes), len: bytes.length })
    })
    expect(problems).toEqual(["page 2 part 0: filter is LZWDecode, not FlateDecode alone"])
  })

  it("keep the offset in the file's frame when the file is a view into a larger buffer", async () => {
    const { file, raw } = pdf()
    const padded = new Uint8Array(file.length + 64)
    padded.set(file, 64)
    const { streams } = await contentStreams(padded.subarray(64))
    expect(streams[0]!.span.offset).toBe(Buffer.from(file).indexOf(raw[0]!))
  })
})
