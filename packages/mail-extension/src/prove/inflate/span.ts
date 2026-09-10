/**
 * Where a PDF's content streams sit in the file, which is where the base64 leaf sees them.
 *
 * The inflate proof names its stream by a `StreamSpan`: the offset of the zlib stream's first byte
 * in the decoded attachment, and its length as the PDF's `/Length` delimits it. The decoded
 * attachment is the PDF itself, so the offset is the raw stream's position in the file. One span per
 * content stream, in the page tree's order; a page whose `/Contents` is an array has one per part.
 *
 * Only a stream the proof can take is returned: FlateDecode alone, with no predictor. Anything else
 * is named in `problems`, because a page the proof cannot read is a page whose figures no lane saw.
 */

import {
  dictGet,
  expandObjectStreams,
  nameValue,
  numberValue,
  parsePdfObjects,
  type PdfDocument,
  type PdfValue,
} from "../../invoice/pdfObjects"
import { pdfPages } from "../../invoice/pdfText"
import type { StreamSpan } from "./claim"

export interface ContentStream {
  /** Index in the catalog's page tree. */
  page: number
  /** Position in the page's `/Contents`, zero unless it is an array. */
  part: number
  /** The zlib stream as `/Length` delimits it: header, DEFLATE data and adler32. */
  bytes: Uint8Array
  span: StreamSpan
}

export interface ContentStreams {
  streams: ContentStream[]
  problems: string[]
}

export async function contentStreams(pdf: Uint8Array): Promise<ContentStreams> {
  const document = parsePdfObjects(pdf)
  await expandObjectStreams(document)
  const streams: ContentStream[] = []
  const problems: string[] = []

  pdfPages(document).forEach((page, pageIndex) => {
    const contents = document.resolve(dictGet(page, "Contents"))
    const parts = contents?.kind === "array" ? contents.items : contents ? [contents] : []
    parts.forEach((item, part) => {
      const where = `page ${pageIndex} part ${part}`
      const stream = document.resolve(item)
      if (stream?.kind !== "stream") {
        problems.push(`${where}: contents are not a stream`)
        return
      }
      const refused = refusal(document, stream)
      if (refused !== null) {
        problems.push(`${where}: ${refused}`)
        return
      }
      // A stream's bytes are a view into the file, and a view into anything else has no offset in it.
      if (stream.raw.buffer !== pdf.buffer) {
        problems.push(`${where}: stream bytes are not the file's own`)
        return
      }
      streams.push({
        page: pageIndex,
        part,
        bytes: stream.raw,
        span: { offset: stream.raw.byteOffset - pdf.byteOffset, len: stream.raw.length },
      })
    })
  })
  return { streams, problems }
}

/** Why the inflate proof cannot take this stream, or null. */
function refusal(document: PdfDocument, stream: PdfValue): string | null {
  const filter = document.resolve(dictGet(stream, "Filter"))
  const names =
    filter?.kind === "array"
      ? filter.items.map((item) => nameValue(document.resolve(item)))
      : [nameValue(filter)]
  if (names.length !== 1 || (names[0] !== "FlateDecode" && names[0] !== "Fl")) {
    return `filter is ${names.map((n) => n ?? "none").join(" then ")}, not FlateDecode alone`
  }
  const parms = document.resolve(dictGet(stream, "DecodeParms"))
  const first = parms?.kind === "array" ? document.resolve(parms.items[0]) : parms
  const predictor = numberValue(document.resolve(dictGet(first, "Predictor"))) ?? 1
  if (predictor > 1) return "stream uses a predictor, so its inflated bytes are not its content"
  return null
}
