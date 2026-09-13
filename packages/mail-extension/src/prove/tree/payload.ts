/** The exact signed-body interval the PDF decoder must consume, before any proof is made. */
import { binaryToBytes, bytesToBinary } from "../../invoice/bytes"
import { leafParts, parseMessage } from "../../invoice/mime"

export interface PdfPayload {
  start: number
  end: number
  bytes: Uint8Array
}

/** Preserve MIME source offsets. Repeated PDFs and unsupported encodings fail closed. */
export function pdfPayload(headers: string, body: Uint8Array): PdfPayload | null {
  const prefix = `${headers}\r\n\r\n`
  const message = parseMessage(binaryToBytes(prefix + bytesToBinary(body)))
  const pdfs = leafParts(message).filter((part) => part.mediaType === "application/pdf")
  if (pdfs.length === 0) return null
  if (pdfs.length !== 1) throw new Error("the signed message carries multiple PDF attachments")
  const part = pdfs[0]!
  if (part.transferEncoding !== "base64")
    throw new Error("the PDF attachment is not base64 encoded")
  const start = part.source.bodyStart - prefix.length
  const rawEnd = part.source.bodyEnd - prefix.length
  if (
    start < 4 ||
    bytesToBinary(body.subarray(start - 4, start)) !== "\r\n\r\n" ||
    bytesToBinary(body.subarray(rawEnd, rawEnd + 4)) !== "\r\n--"
  )
    throw new Error("the PDF proof requires a complete multipart MIME envelope")
  const end = rawEnd + 2
  if (start < 0 || end > body.length || start >= end)
    throw new Error("the PDF payload has no signed byte interval")
  const encoded = bytesToBinary(body.subarray(start, end)).replace(/[\r\n]/g, "")
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new Error("the PDF payload is not canonical base64")
  }
  const decoded = atob(encoded)
  if (btoa(decoded) !== encoded) throw new Error("the PDF payload has nonzero base64 padding bits")
  const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0))
  if (bytes.length === 0) throw new Error("the PDF payload is empty")
  if (bytes.length !== part.body.length || bytes.some((byte, i) => byte !== part.body[i])) {
    throw new Error("the PDF payload disagrees with MIME transfer decoding")
  }
  return { start, end, bytes }
}

/** The initial proof profile authenticates one canonical two-part envelope, with no hidden parts. */
export function pdfEnvelope(
  body: Uint8Array,
  payload: PdfPayload,
): { boundary: number[]; boundary_len: number; filename: number[]; filename_len: number } {
  const text = bytesToBinary(body)
  const boundary = /^--([A-Za-z0-9_=-]{1,70})\r\n/.exec(text)?.[1]
  if (!boundary) throw new Error("the PDF proof requires the canonical two-part MIME envelope")
  const quotedName =
    /Content-Type: application\/pdf; name="([\x20-\x21\x23-\x5b\x5d-\x7e]{1,128})"\r\n/.exec(
      text.slice(0, payload.start),
    )?.[1]
  if (!quotedName) throw new Error("the PDF proof requires a canonical attachment filename")
  if (payload.start > 768) throw new Error("the PDF MIME prefix exceeds the supported profile")
  const prefix = `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\n\r\n\r\n--${boundary}\r\nContent-Type: application/pdf; name="${quotedName}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${quotedName}"\r\n\r\n`
  if (text.slice(0, payload.start) !== prefix || text.slice(payload.end) !== `--${boundary}--\r\n`)
    throw new Error(
      "the PDF proof requires one empty text part and one PDF, with no additional MIME parts or epilogue",
    )
  const padded = (value: string, width: number) => [
    ...Array.from(value, (c) => c.charCodeAt(0)),
    ...new Array<number>(width - value.length).fill(0),
  ]
  return {
    boundary: padded(boundary, 70),
    boundary_len: boundary.length,
    filename: padded(quotedName, 128),
    filename_len: quotedName.length,
  }
}
