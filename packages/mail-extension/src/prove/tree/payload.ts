/** Exact signed-body PDF provenance from the same bounded MIME grammar as the proof. */
import { bytesToBinary } from "../../invoice/bytes"
import { parseMimeBody, parseMimeHeaders, type MimeTraversal } from "./mime"
export { parseRootMimeHeaders } from "./mime"

export interface PdfPayload {
  start: number
  end: number
  bytes: Uint8Array
  /** Complete traversal, including the outer boundary and both continuation states. */
  mime: MimeTraversal
}

function decodePdf(body: Uint8Array, start: number, end: number): Uint8Array {
  if (start < 0 || end > body.length || start >= end)
    throw new Error("the PDF payload has no signed byte interval")
  const encoded = bytesToBinary(body.subarray(start, end)).replace(/[\r\n]/g, "")
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
    throw new Error("the PDF payload is not canonical base64")
  const decoded = atob(encoded)
  if (btoa(decoded) !== encoded) throw new Error("the PDF payload has nonzero base64 padding bits")
  const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0))
  if (bytes.length === 0) throw new Error("the PDF payload is empty")
  return bytes
}

/** Enumerate every MIME part; no caller-supplied offset chooses which PDF exists. */
export function pdfPayload(headers: string, body: Uint8Array): PdfPayload | null {
  const root = parseMimeHeaders(headers)
  if (root.media === 3)
    throw new Error("the PDF proof requires a complete multipart MIME envelope")
  if (root.media !== 1 && root.media !== 2) return null
  if (!root.has_boundary) throw new Error("MIME multipart root has no boundary")
  if (root.encoding > 3) throw new Error("MIME multipart root transfer encoding is unsupported")
  const mime = parseMimeBody(body, root.boundary, root.boundary_len, true)
  if (mime.final.pdf_count === 0) return null
  return { start: mime.start, end: mime.end, bytes: decodePdf(body, mime.start, mime.end), mime }
}

/** Revalidate the complete frame before witness construction, including opaque surrounding parts. */
export function pdfEnvelope(body: Uint8Array, payload: PdfPayload): MimeTraversal {
  if (!payload.mime) throw new Error("the PDF payload has no authenticated MIME traversal")
  const mime = parseMimeBody(body, payload.mime.boundary, payload.mime.boundary_len)
  if (mime.start !== payload.start || mime.end !== payload.end)
    throw new Error("the PDF payload interval disagrees with complete MIME traversal")
  const decoded = decodePdf(body, mime.start, mime.end)
  if (decoded.length !== payload.bytes.length || decoded.some((byte, i) => byte !== payload.bytes[i]))
    throw new Error("the PDF payload bytes disagree with signed MIME decoding")
  return mime
}
