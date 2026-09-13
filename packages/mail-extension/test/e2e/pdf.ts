/**
 * The smallest PDF that prints an invoice, written here so the demo owns the document it reads.
 *
 * A real supplier's PDF is a subset font, a Flate content stream and 30 KB of producer furniture,
 * and none of that is what the chain is being shown to do. What matters is that the bytes reaching
 * `readPdfText` are a PDF and not a fixture shaped like one: uncompressed page content, one
 * Helvetica in WinAnsi, one show operator per line. Every glyph the demo reads back came out of a
 * content stream.
 *
 * One line is one `Tj`, so the spaces inside a line are the producer's own bytes rather than gaps
 * the reader has to infer from glyph advances. That keeps the extracted text stable without a
 * `/Widths` array, which a demo document has no other reason to carry.
 */

import { deflateSync } from "node:zlib"
import { classicPdf, contentStream } from "../objects/fixtures"

/** A4 in points, and the margin the text block starts at. */
const PAGE = { width: 595, height: 842, left: 56, top: 786 }
const SIZE = 11
const LEADING = 15

/** WinAnsi is Latin-1 over the printable range, so a byte is a glyph and a glyph is a byte. */
const escape = (line: string): string => line.replace(/([\\()])/g, "\\$1")

/**
 * `pad` makes a PDF the tree can be shown folding: a body under 4 KiB is one leaf and no fold.
 *
 * The content stream is Flate-encoded, as every producer's is, so the inflate lane has a stream to
 * prove: one zlib block, which is what a page of text compresses to and what `MAX_BLOCKS` allows.
 */
export function pdfInvoice(
  lines: readonly string[],
  pad = 0,
  extra: {
    page?: string
    resources?: string
    resourceValue?: string
    inheritResources?: boolean
    objects?: readonly string[]
  } = {},
): Uint8Array {
  const content = deflateSync(
    Buffer.from(
      [
        "BT",
        `/F1 ${SIZE} Tf`,
        `1 0 0 1 ${PAGE.left} ${PAGE.top} Tm`,
        `${LEADING} TL`,
        ...lines.map((line) => `(${escape(line)}) Tj T*`),
        "ET",
      ].join("\n"),
      "latin1",
    ),
    { level: 9 },
  )

  const resources = extra.resourceValue ?? `<</Font<</F1 4 0 R>>${extra.resources ?? ""}>>`
  const resourceEntry = `/Resources${extra.resourceValue ? " " : ""}${resources}`
  const objects: Buffer[] = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[3 0 R]/Count 1${extra.inheritResources ? resourceEntry : ""}>>`,
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${PAGE.width} ${PAGE.height}]` +
      `${extra.inheritResources ? "" : resourceEntry}${extra.page ?? ""}/Contents 5 0 R>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  ].map((s) => Buffer.from(s, "latin1"))
  objects.push(
    Buffer.concat([
      Buffer.from(`<</Length ${content.length}/Filter/FlateDecode>>\nstream\n`, "latin1"),
      content,
      Buffer.from("\nendstream", "latin1"),
    ]),
  )
  for (const body of extra.objects ?? []) objects.push(Buffer.from(body, "latin1"))
  // A comment carries no glyphs and no structure, so padding the file cannot change what the
  // reader finds - only how many bytes the signature covers, which is what sizes the tree.
  if (pad > 0) objects.push(Buffer.from(`<</Type/Filler/Note(${"x".repeat(pad)})>>`, "latin1"))

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")]
  let length = parts[0].length
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(length)
    const object = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      body,
      Buffer.from("\nendobj\n", "latin1"),
    ])
    parts.push(object)
    length += object.length
  })

  const xref = length
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) tail += `${String(offset).padStart(10, "0")} 00000 n \n`
  tail += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`
  parts.push(Buffer.from(tail, "latin1"))

  return new Uint8Array(Buffer.concat(parts))
}

/** Each synthetic page has its own authenticated Flate stream and shares one standard font. */
export function pdfInvoicePages(pages: readonly (readonly string[])[], pad = 0): Uint8Array {
  if (!pages.length) throw new Error("a fixture needs at least one page")
  const objects: (string | Uint8Array)[] = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}]/Count ${pages.length}>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  ]
  pages.forEach((lines, i) => {
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${PAGE.width} ${PAGE.height}]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`,
      contentStream([
        "BT", `/F1 ${SIZE} Tf`, `1 0 0 1 ${PAGE.left} ${PAGE.top} Tm`, `${LEADING} TL`,
        ...lines.map((line) => `(${escape(line)}) Tj T*`), "ET",
      ].join("\n")),
    )
  })
  if (pad > 0) objects.push(`<</Type/Filler/Note(${"x".repeat(pad)})>>`)
  return classicPdf(objects)
}
