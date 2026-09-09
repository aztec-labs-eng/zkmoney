/**
 * Invoice extraction: raw RFC 822 bytes in, one structured invoice or null out.
 *
 * Order of attack, deterministic first:
 *
 * 1. A standalone EN 16931 XML attachment — UN/CEFACT CII or UBL / PEPPOL.
 * 2. EN 16931 XML embedded in a PDF/A-3 attachment (ZUGFeRD / Factur-X). Reaching it means reading
 *    the PDF's catalog `/Names /EmbeddedFiles` name tree down to the attachment's stream; that is
 *    implemented in `pdfEmbedded.ts` over a small PDF object reader, with no PDF dependency, and its
 *    limits (no cross-reference table, Flate-only streams, no decryption) are documented there.
 * 3. Patterns over the subject and text body, always low confidence.
 *
 * Every result names the path that produced it, so the UI never has to treat a parsed invoice and a
 * regex guess alike.
 *
 * The whole module is browser-only: typed arrays, TextDecoder and DecompressionStream, no Node
 * built-ins and no dependencies.
 */

export { extractInvoice } from "./extract"
export { isStructuredInvoice } from "./types"
export type { ExtractedInvoice, InvoiceConfidence, InvoiceMethod, InvoiceOrigin } from "./types"

export {
  decodeEncodedWords,
  decodeTextPart,
  headerValue,
  leafParts,
  parseMessage,
  walkParts,
} from "./mime"
export type { MimeHeader, MimePart } from "./mime"

export { detectEInvoiceFormat, readEInvoice } from "./einvoice"
export type { EInvoiceFields, EInvoiceFormat } from "./einvoice"

export { readEmbeddedFiles } from "./pdfEmbedded"
export type { PdfEmbeddedFile, PdfEmbeddedFiles } from "./pdfEmbedded"

export { extractHeuristic } from "./heuristic"
export type { HeuristicInput, HeuristicInvoice } from "./heuristic"

export { parseXml } from "./xml"
export type { XmlNode } from "./xml"
