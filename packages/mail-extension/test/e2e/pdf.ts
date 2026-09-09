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

/** A4 in points, and the margin the text block starts at. */
const PAGE = { width: 595, height: 842, left: 56, top: 786 }
const SIZE = 11
const LEADING = 15

/** WinAnsi is Latin-1 over the printable range, so a byte is a glyph and a glyph is a byte. */
const escape = (line: string): string => line.replace(/([\\()])/g, "\\$1")

/** `pad` makes a PDF the tree can be shown folding: a body under 4 KiB is one leaf and no fold. */
export function pdfInvoice(lines: readonly string[], pad = 0): Uint8Array {
  const content = [
    "BT",
    `/F1 ${SIZE} Tf`,
    `1 0 0 1 ${PAGE.left} ${PAGE.top} Tm`,
    `${LEADING} TL`,
    ...lines.map((line) => `(${escape(line)}) Tj T*`),
    "ET",
  ].join("\n")

  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${PAGE.width} ${PAGE.height}]` +
      "/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
    // A comment carries no glyphs and no structure, so padding the file cannot change what the
    // reader finds - only how many bytes the signature covers, which is what sizes the tree.
    ...(pad > 0 ? [`<</Type/Filler/Note(${"x".repeat(pad)})>>`] : []),
  ]

  let out = "%PDF-1.4\n"
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })

  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`
  out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`

  return Uint8Array.from(out, (c) => c.charCodeAt(0) & 0xff)
}
