import { deflateSync } from "node:zlib"

/** Synthetic PDF bytes only; no supplier documents or financial data are stored in these fixtures. */
export function classicPdf(
  bodies: readonly (string | Uint8Array)[],
  beforeXref = "",
  trailer = "",
): Uint8Array {
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")]
  let length = parts[0]!.length
  const offsets: number[] = []
  bodies.forEach((body, i) => {
    offsets.push(length)
    const bytes = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      typeof body === "string" ? Buffer.from(body, "latin1") : body,
      Buffer.from("\nendobj\n", "latin1"),
    ])
    parts.push(bytes)
    length += bytes.length
  })
  parts.push(Buffer.from(beforeXref, "latin1"))
  length += Buffer.byteLength(beforeXref, "latin1")
  let tail = `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) tail += `${String(offset).padStart(10, "0")} 00000 n \n`
  tail += `trailer\n<</Size ${
    bodies.length + 1
  }/Root 1 0 R${trailer}>>\nstartxref\n${length}\n%%EOF\n`
  parts.push(Buffer.from(tail, "latin1"))
  return new Uint8Array(Buffer.concat(parts))
}

export const contentStream = (value: string, extra = ""): Uint8Array => {
  const bytes = deflateSync(Buffer.from(value, "latin1"))
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(`<</Length ${bytes.length}/Filter/FlateDecode${extra}>>\nstream\n`, "latin1"),
      bytes,
      Buffer.from("\nendstream", "latin1"),
    ]),
  )
}

export const TWO_PAGE_BODIES = [
  "<</Type/Catalog/Pages 2 0 R>>",
  "<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2/Resources<</Font<</F1 4 0 R>>>>>>",
  "<</Type/Page/Parent 2 0 R/Contents 5 0 R>>",
  "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  contentStream("BT /F1 12 Tf (Subtotal GBP 100.00) Tj ET"),
  "<</Type/Page/Parent 2 0 R/Contents 7 0 R>>",
  contentStream("BT /F1 12 Tf (Total GBP 120.00) Tj ET"),
] as const
