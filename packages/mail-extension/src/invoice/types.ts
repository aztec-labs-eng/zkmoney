/**
 * Result shape for invoice extraction.
 *
 * A parsed EN 16931 document and a regex guess are not the same kind of fact, so every result names
 * the path that produced it and carries a confidence the UI can gate on.
 */

/**
 * Which extractor produced a result.
 *
 * - `factur-x` — CII XML lifted out of a PDF/A-3 attachment (ZUGFeRD / Factur-X / Order-X family).
 * - `cii-xml` — standalone UN/CEFACT Cross Industry Invoice attachment.
 * - `ubl-xml` — UBL / PEPPOL invoice, attached directly or embedded in a PDF.
 * - `heuristic` — patterns over the subject and text body.
 */
export type InvoiceMethod = "factur-x" | "cii-xml" | "ubl-xml" | "heuristic"

/** `high` and `medium` are only ever reached through a structured parse. */
export type InvoiceConfidence = "high" | "medium" | "low"

/** Where in the message the winning evidence sat. */
export interface InvoiceOrigin {
  /** Attachment filename, or the embedded file's name inside the carrier PDF. */
  filename: string | null
  mediaType: string | null
  /** Set when the XML came out of a PDF; names the PDF. */
  containerFilename?: string
}

export interface ExtractedInvoice {
  method: InvoiceMethod
  confidence: InvoiceConfidence
  /** Seller / supplier name. */
  issuer: string | null
  /** Invoice number (BT-1). */
  reference: string | null
  /** Decimal string with a `.` separator, kept verbatim from the document. Never a float. */
  totalAmount: string | null
  /** ISO 4217, upper case. */
  currency: string | null
  /** ISO 8601 `YYYY-MM-DD`. */
  dueDate: string | null
  /** ISO 8601 `YYYY-MM-DD`. */
  issueDate: string | null
  origin: InvoiceOrigin
  /** Recoverable defects: a field the document omitted, an amount that did not parse. */
  warnings: string[]
}

/** True when the result came from a parsed e-invoicing document rather than a guess. */
export function isStructuredInvoice(invoice: ExtractedInvoice): boolean {
  return invoice.method !== "heuristic"
}
