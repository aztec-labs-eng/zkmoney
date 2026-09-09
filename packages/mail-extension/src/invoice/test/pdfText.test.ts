import { describe, expect, it } from "vitest"
import { binaryToBytes } from "../bytes"
import { readPdfText } from "../pdfText"

/** A one-page PDF with an uncompressed content stream. */
function pdf(content: string, objects = ""): Uint8Array {
  return binaryToBytes(
    "%PDF-1.7\n" +
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n" +
      `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n` +
      "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n" +
      objects +
      "%%EOF\n",
  )
}

describe("reading the total off a PDF page", () => {
  it("reads a literal string", async () => {
    const text = await readPdfText(pdf("BT /F1 12 Tf (Total due) Tj ET"))
    expect(text).toContain("Total due")
  })

  // The pound sign is 0xa3 in WinAnsi, written as an octal escape by most producers.
  it("reads a sterling figure", async () => {
    const text = await readPdfText(pdf("BT /F1 12 Tf (\\243760.80) Tj ET"))
    expect(text).toContain("£760.80")
  })

  // A TJ array is how justified text arrives; a large negative kern is the word gap.
  it("reads a kerned array as spaced words", async () => {
    const text = await readPdfText(pdf("BT /F1 12 Tf [(Total)-400(due)-400(\\243760.80)] TJ ET"))
    expect(text.replace(/\s+/g, " ")).toContain("Total due £760.80")
  })

  it("reads a hex string", async () => {
    const text = await readPdfText(pdf("BT /F1 12 Tf <546F74616C> Tj ET"))
    expect(text).toContain("Total")
  })

  // Type 3 subset fonts code glyphs arbitrarily, so ToUnicode is the only thing that says what a
  // code means. This is the Adfin shape.
  it("maps glyph codes through a ToUnicode CMap", async () => {
    const cmap =
      "/CIDInit /ProcSet findresource begin\nbegincmap\n1 beginbfchar\n<01> <00A3>\nendbfchar\n" +
      "1 beginbfrange\n<02> <04> <0037>\nendbfrange\nendcmap\n"
    const doc = pdf("BT /F9 12 Tf <01020304> Tj ET").length
    void doc
    const raw =
      "%PDF-1.7\n" +
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F9 5 0 R >> >> >>\nendobj\n" +
      "4 0 obj\n<< /Length 30 >>\nstream\nBT /F9 12 Tf <01020304> Tj ET\nendstream\nendobj\n" +
      "5 0 obj\n<< /Type /Font /Subtype /Type3 /ToUnicode 6 0 R >>\nendobj\n" +
      `6 0 obj\n<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream\nendobj\n%%EOF\n`
    const text = await readPdfText(binaryToBytes(raw))
    expect(text).toContain("£789")
  })

  it("returns nothing for a PDF with no page", async () => {
    expect(await readPdfText(binaryToBytes("%PDF-1.7\n%%EOF\n"))).toBe("")
  })
})

describe("a producer that compresses its CMap", () => {
  const deflate = async (text: string): Promise<Uint8Array> => {
    const cs = new CompressionStream("deflate")
    const w = cs.writable.getWriter()
    void w.write(new TextEncoder().encode(text))
    void w.close()
    return new Uint8Array(await new Response(cs.readable).arrayBuffer())
  }

  // Aspose and most producers Flate the ToUnicode stream. Reading it raw maps every glyph of a
  // subset font to nothing and yields an empty page with no error.
  it("still maps glyph codes", async () => {
    const cmap = "begincmap\n1 beginbfchar\n<01> <00A3>\nendbfchar\nendcmap\n"
    const packed = await deflate(cmap)
    let stream = ""
    for (const b of packed) stream += String.fromCharCode(b)
    const raw =
      "%PDF-1.7\n" +
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F9 5 0 R >> >> >>\nendobj\n" +
      "4 0 obj\n<< /Length 26 >>\nstream\nBT /F9 12 Tf <01> Tj ET\nendstream\nendobj\n" +
      "5 0 obj\n<< /Type /Font /Subtype /Type3 /ToUnicode 6 0 R >>\nendobj\n" +
      `6 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n${stream}\nendstream\nendobj\n%%EOF\n`
    expect(await readPdfText(binaryToBytes(raw))).toContain("£")
  })
})
