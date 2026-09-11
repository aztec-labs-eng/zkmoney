import { describe, expect, it } from "vitest"
import { binaryToBytes } from "../bytes"
import { readPdfText } from "../pdfText"

/** Objects numbered from one, in the order given. */
function build(objects: string[]): Uint8Array {
  let raw = "%PDF-1.7\n"
  objects.forEach((body, i) => {
    raw += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  return binaryToBytes(`${raw}%%EOF\n`)
}

const stream = (dict: string, data: string): string =>
  `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`

const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

/** A one-page PDF with an uncompressed content stream and one WinAnsi font. */
function pdf(content: string, font = HELVETICA): Uint8Array {
  return build([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    stream("", content),
    font,
  ])
}

const read = async (bytes: Uint8Array): Promise<string> => (await readPdfText(bytes)).text

describe("reading the total off a PDF page", () => {
  it("reads a literal string", async () => {
    expect(await read(pdf("BT /F1 12 Tf (Total due) Tj ET"))).toContain("Total due")
  })

  // The pound sign is 0xa3 in WinAnsi, written as an octal escape by most producers.
  it("reads a sterling figure", async () => {
    expect(await read(pdf("BT /F1 12 Tf (\\243744.00) Tj ET"))).toContain("£744.00")
  })

  // A TJ array is how justified text arrives; a large negative kern is the word gap.
  it("reads a kerned array as spaced words", async () => {
    const text = await read(pdf("BT /F1 12 Tf [(Total)-400(due)-400(\\243744.00)] TJ ET"))
    expect(text.replace(/\s+/g, " ")).toContain("Total due £744.00")
  })

  it("reads a hex string", async () => {
    expect(await read(pdf("BT /F1 12 Tf <546F74616C> Tj ET"))).toContain("Total")
  })

  it("returns nothing for a PDF with no page", async () => {
    expect(await read(binaryToBytes("%PDF-1.7\n%%EOF\n"))).toBe("")
  })
})

describe("mapping glyph codes", () => {
  const CMAP =
    "/CIDInit /ProcSet findresource begin\nbegincmap\n1 beginbfchar\n<01> <00A3>\nendbfchar\n" +
    "1 beginbfrange\n<02> <04> <0037>\nendbfrange\nendcmap\n"

  // Type 3 subset fonts code glyphs arbitrarily, so ToUnicode is the only thing that says what a
  // code means. This is the Adfin shape.
  it("maps single-byte codes through a ToUnicode CMap", async () => {
    const bytes = build([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      stream("", "BT /F1 12 Tf <01020304> Tj ET"),
      "<< /Type /Font /Subtype /Type3 /ToUnicode 6 0 R >>",
      stream("", CMAP),
    ])
    expect(await read(bytes)).toContain("£789")
  })

  /*
   * A composite font addresses a two-byte CID, and its CMap sources are four hex digits to match.
   * Walking the string one byte at a time looks up a code the CMap has never heard of for every
   * glyph on the page, so the invoice reads as blank rather than as wrong.
   */
  it("maps two-byte codes for a Type0 font", async () => {
    const cmap =
      "begincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" +
      "1 beginbfchar\n<0024> <00A3>\nendbfchar\n" +
      "1 beginbfrange\n<0013> <0015> <0037>\nendbfrange\nendcmap\n"
    const bytes = build([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      stream("", "BT /F1 12 Tf <0024001300140015> Tj ET"),
      "<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >>",
      stream("", cmap),
    ])
    expect(await read(bytes)).toContain("£789")
  })

  // Aspose and most producers Flate the ToUnicode stream. Reading it raw maps every glyph of a
  // subset font to nothing and yields an empty page with no error.
  it("maps codes through a compressed CMap", async () => {
    const packed = await deflate("begincmap\n1 beginbfchar\n<01> <00A3>\nendbfchar\nendcmap\n")
    let data = ""
    for (const b of packed) data += String.fromCharCode(b)
    const bytes = build([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      stream("", "BT /F1 12 Tf <01> Tj ET"),
      "<< /Type /Font /Subtype /Type3 /ToUnicode 6 0 R >>",
      stream("/Filter /FlateDecode", data),
    ])
    expect(await read(bytes)).toContain("£")
  })

  /*
   * A page of glyphs nothing mapped and a page with no text on it are the same empty string, and
   * they call for different answers: one is a font this reader cannot follow, the other an invoice
   * that prints no total.
   */
  it("counts the codes it could not map", async () => {
    const bytes = build([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      stream("", "BT /F1 12 Tf <0102> Tj ET"),
      "<< /Type /Font /Subtype /Type3 /Encoding << /Differences [1 /g1 /g2] >> >>",
      "<< >>",
    ])
    const found = await readPdfText(bytes)
    expect(found.text).toBe("")
    expect(found.unmapped).toBe(2)
  })

  it("counts nothing unmapped on a page it read", async () => {
    expect((await readPdfText(pdf("BT /F1 12 Tf (Total) Tj ET"))).unmapped).toBe(0)
  })
})

const deflate = async (text: string): Promise<Uint8Array> => {
  const cs = new CompressionStream("deflate")
  const writer = cs.writable.getWriter()
  void writer.write(new TextEncoder().encode(text))
  void writer.close()
  return new Uint8Array(await new Response(cs.readable).arrayBuffer())
}

/*
 * A total and the label beside it are two cells of one table row, drawn as two runs at the same
 * baseline. Breaking a line on every move puts them on separate lines, and the classifier scores a
 * figure by what stands in front of it, so the label stops counting for the figure it names.
 */
describe("line structure from the text matrix", () => {
  it("keeps two runs at the same baseline on one line", async () => {
    const text = await read(
      pdf("BT /F1 12 Tf 1 0 0 1 60 700 Tm (Total due) Tj 1 0 0 1 300 700 Tm (\\243744.00) Tj ET"),
    )
    expect(text.trim()).toBe("Total due £744.00")
  })

  it("opens a line at a new baseline", async () => {
    const text = await read(
      pdf("BT /F1 12 Tf 1 0 0 1 60 700 Tm (Total due) Tj 1 0 0 1 60 680 Tm (\\243744.00) Tj ET"),
    )
    expect(text.trim()).toBe("Total due\n£744.00")
  })

  it("keeps a horizontal Td on one line and breaks on a vertical one", async () => {
    const across = await read(pdf("BT /F1 12 Tf 60 700 Td (IBAN:) Tj 200 0 Td (GB33) Tj ET"))
    expect(across.trim()).toBe("IBAN: GB33")
    const down = await read(pdf("BT /F1 12 Tf 60 700 Td (IBAN:) Tj 0 -14 Td (GB33) Tj ET"))
    expect(down.trim()).toBe("IBAN:\nGB33")
  })

  /* A right-aligned decimal column is drawn as two runs, and a space through a figure loses it. */
  it("does not space a figure drawn as an integer run and a fraction run", async () => {
    const text = await read(
      pdf("BT /F1 12 Tf 1 0 0 1 60 700 Tm (Total due \\243744) Tj 1 0 0 1 300 700 Tm (.00) Tj ET"),
    )
    expect(text.trim()).toBe("Total due £744.00")
  })

  // Two runs of bare digits are two numbers, and joining them invents a figure the page never had.
  it("still spaces two runs of digits apart", async () => {
    const text = await read(
      pdf("BT /F1 12 Tf 1 0 0 1 60 700 Tm (Qty 2) Tj 1 0 0 1 300 700 Tm (429.00) Tj ET"),
    )
    expect(text.trim()).toBe("Qty 2 429.00")
  })

  it("opens a line on T* and on the show operators that carry it", async () => {
    const text = await read(pdf("BT /F1 12 Tf 14 TL (one) Tj T* (two) Tj (three) ' ET"))
    expect(text.trim()).toBe("one\ntwo\nthree")
  })

  // A producer that opens a text object per table cell says nothing about lines by doing so.
  it("does not break between two text objects at the same baseline", async () => {
    const text = await read(
      pdf(
        "BT /F1 12 Tf 1 0 0 1 60 700 Tm (Total due) Tj ET " +
          "BT /F1 12 Tf 1 0 0 1 300 700 Tm (\\243744.00) Tj ET",
      ),
    )
    expect(text.trim()).toBe("Total due £744.00")
  })
})

/*
 * Producers that place every glyph themselves, which is what a page laid out by a browser engine
 * looks like. Every letter arrives behind its own move, so a move alone cannot mean a space: the
 * page reads as `T a x   I n v o i c e` and a figure spelt `2,2 3 1.4 6` stops being a figure.
 * What separates a word gap from the next letter is the width of the letter before it.
 */
describe("a producer that positions every glyph", () => {
  // Half an em per glyph, in the 1/2048 glyph space this producer's font matrix declares.
  const TYPE3 =
    "<< /Type /Font /Subtype /Type3 /FirstChar 1 /Widths [1024 1024 1024 1024] " +
    "/FontMatrix [0.00048828125 0 0 -0.00048828125 0 0] " +
    "/Encoding << /Differences [1 /uni0054 /uni0061 /uni0078 /space] >> >>"

  const glyphs = (moves: [number, string][]): string =>
    moves.map(([dx, code]) => `${dx} 0 Td <${code}> Tj`).join(" ")

  it("does not read one glyph advance as a space", async () => {
    // 12 units at 24pt is exactly half an em, which is what each of these glyphs is wide.
    const content = `BT /F1 24 Tf 1 0 0 1 40 700 Tm <01> Tj ${glyphs([
      [12, "02"],
      [12, "03"],
    ])} ET`
    expect((await read(pdf(content, TYPE3))).trim()).toBe("Tax")
  })

  it("still reads a real gap between two cells as a space", async () => {
    const content = `BT /F1 24 Tf 1 0 0 1 40 700 Tm <01> Tj ${glyphs([[60, "01"]])} ET`
    expect((await read(pdf(content, TYPE3))).trim()).toBe("T T")
  })

  // A producer drawing at a fiftieth scale steps the pen in hundreds of text-space units, which is
  // six page units and half a word gap. Reading those steps as page units spaces every glyph.
  it("takes a positioning step through the text matrix", async () => {
    const content = `BT /F1 200 Tf 0.05 0 0 0.05 40 700 Tm <01> Tj ${glyphs([
      [120, "02"],
      [120, "03"],
    ])} ET`
    expect((await read(pdf(content, TYPE3))).trim()).toBe("Tax")
  })

  // A composite font keeps its widths on its descendant, against the CID rather than the code.
  it("takes the widths of a composite font from its descendant", async () => {
    const cmap =
      "begincmap\n1 beginbfchar\n<0001> <0054>\nendbfchar\n" +
      "1 beginbfrange\n<0002> <0003> <0061>\nendbfrange\nendcmap\n"
    const bytes = build([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      stream("", "BT /F1 20 Tf 1 0 0 1 40 700 Tm <0001> Tj 10 0 Td <0002> Tj 10 0 Td <0003> Tj ET"),
      "<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /DescendantFonts [7 0 R] " +
        "/ToUnicode 6 0 R >>",
      stream("", cmap),
      "<< /Type /Font /Subtype /CIDFontType2 /DW 1000 /W [1 [500 500 500]] >>",
    ])
    expect((await read(bytes)).trim()).toBe("Tab")
  })

  it("reads a kern smaller than a word gap as no gap at all", async () => {
    expect((await read(pdf("BT /F1 12 Tf [(To)-80(tal)] TJ ET"))).trim()).toBe("Total")
  })
})

describe("content a tokeniser can trip over", () => {
  // Tagged PDFs wrap every paragraph in one of these, and reading `<</MCID 0>>` as a hex string
  // pushes bytes that are not text onto the operand stack.
  it("skips an inline dictionary, nested or not", async () => {
    const text = await read(
      pdf("BT /F1 12 Tf /P <</MCID 0 /X <</Y 1>> >> BDC (Total due) Tj EMC ET"),
    )
    expect(text.trim()).toBe("Total due")
  })

  it("skips an inline dictionary holding a bracket in a string", async () => {
    const text = await read(pdf("BT /F1 12 Tf /Span <</ActualText (a>b)>> BDC (Total) Tj EMC ET"))
    expect(text.trim()).toBe("Total")
  })

  /*
   * Image samples are not tokens. One unbalanced bracket among them opens a string that runs to the
   * next bracket anywhere on the page, and every figure in between disappears into it.
   */
  it("skips an inline image and reads the text after it", async () => {
    const samples = "()("
    const text = await read(
      pdf(
        `BT /F1 12 Tf (Total due) Tj ET q BI /W 2 /H 2 /BPC 8 ID ${samples} EI Q ` +
          "BT /F1 12 Tf 1 0 0 1 60 680 Tm (\\243744.00) Tj ET",
      ),
    )
    expect(text).toContain("Total due")
    expect(text).toContain("£744.00")
  })

  /*
   * Tokenising by slicing the rest of the stream per token is quadratic in the page, and a page of
   * a real invoice is tens of thousands of tokens. The budget here is far above what a linear scan
   * needs and far below what copying the stream per token costs.
   */
  it("reads a page-sized content stream", { timeout: 5000 }, async () => {
    const rows: string[] = []
    for (let i = 0; i < 12000; i += 1) {
      rows.push(`1 0 0 1 60 ${700 - i} Tm [(Item ${i})-400(1.00)] TJ`)
    }
    rows.push("1 0 0 1 60 40 Tm (Total due \\243744.00) Tj")
    const text = await read(pdf(`BT /F1 12 Tf ${rows.join(" ")} ET`))
    expect(text).toContain("Total due £744.00")
  })
})

describe("finding the pages", () => {
  const page = (contents: number, resources: string) =>
    `<< /Type /Page /Parent 2 0 R /Contents ${contents} 0 R ${resources} >>`

  // Object numbers are the producer's, and an incrementally updated file has them in no order at
  // all. The page tree is the only thing that states which page comes first.
  it("reads pages in page-tree order, not object order", async () => {
    const bytes = build([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 >>",
      page(5, "/Resources << /Font << /F1 7 0 R >> >>"),
      page(6, "/Resources << /Font << /F1 7 0 R >> >>"),
      stream("", "BT /F1 12 Tf (second) Tj ET"),
      stream("", "BT /F1 12 Tf (first) Tj ET"),
      HELVETICA,
    ])
    const found = await readPdfText(bytes)
    expect(found.pages).toBe(2)
    expect(found.text.trim()).toBe("first\nsecond")
  })

  // `/Resources` is inheritable, and a page that leans on that has no fonts of its own to find.
  it("takes the resources a page inherits from the tree", async () => {
    const bytes = build([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>",
      page(4, ""),
      stream("", "BT /F1 12 Tf <01> Tj ET"),
      "<< /Type /Font /Subtype /Type3 /Encoding << /Differences [1 /sterling] >> >>",
    ])
    expect(await read(bytes)).toContain("£")
  })

  it("falls back to scanning when the page tree is gone", async () => {
    const bytes = build([
      "<< /Type /Pages /Kids [] /Count 0 >>",
      page(3, "/Resources << /Font << /F1 4 0 R >> >>"),
      stream("", "BT /F1 12 Tf (Total due) Tj ET"),
      HELVETICA,
    ])
    const found = await readPdfText(bytes)
    expect(found.pages).toBe(1)
    expect(found.text).toContain("Total due")
  })
})
