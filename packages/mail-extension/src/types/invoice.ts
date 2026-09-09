/**
 * One invoice read out of one message.
 *
 * A parsed EN 16931 document and a regex over the subject line are not the same kind of fact, so
 * every bound field names the anchor it came from and the result carries the weakest confidence
 * among them. Nothing downstream may treat a guess as a document.
 *
 * `payeeDomain` is the one field extraction cannot supply on its own. It is the From domain of a
 * message whose signature verified and aligned, so it is written by the caller that holds the
 * verdict, never read out of the invoice body: a payee lifted from document text is a payee an
 * attacker chose.
 */

import type { CurrencyCode, DecimalString } from "./money"

/** Where a field's value was read from. */
export type InvoiceAnchor =
  /** CII XML lifted out of a PDF/A-3 attachment (ZUGFeRD / Factur-X / Order-X). */
  | "factur-x"
  /** Standalone UN/CEFACT Cross Industry Invoice attachment. */
  | "cii-xml"
  /** UBL / PEPPOL invoice, attached directly or embedded in a PDF. */
  | "ubl-xml"
  /** Patterns over the text body. */
  | "body-text"
  /** Patterns over the Subject header. */
  | "subject"
  /** The verified, aligned From domain. The only anchor that carries authentication. */
  | "from-header"

/** `high` and `medium` are only ever reached through a structured parse. */
export type InvoiceConfidence = "high" | "medium" | "low"

export type InvoiceFieldName = "payeeDomain" | "reference" | "amount" | "currency" | "dueDate"

/** Which anchor produced each bound field. A field that is null has no entry. */
export type InvoiceAnchors = { readonly [K in InvoiceFieldName]?: InvoiceAnchor }

/** Where in the message the winning evidence sat. */
export interface InvoiceOrigin {
  /** Attachment filename, or the embedded file's name inside the carrier PDF. */
  readonly filename: string | null
  readonly mediaType: string | null
  /** Set when the XML came out of a PDF; names the PDF. */
  readonly containerFilename?: string
}

export interface ExtractedInvoice {
  /** Organizational domain of the verified payee. Null until a verdict supplies it. */
  readonly payeeDomain: string | null
  /** Invoice number (BT-1), as printed. Compared literally, so case and padding matter. */
  readonly reference: string | null
  /** Exact decimal, verbatim from the document. Never a float. */
  readonly amount: DecimalString | null
  readonly currency: CurrencyCode | null
  /** ISO 8601 `YYYY-MM-DD`. */
  readonly dueDate: string | null
  /** ISO 8601 `YYYY-MM-DD`. */
  readonly issueDate: string | null
  /** Seller name as printed. Display only: it is unauthenticated text. */
  readonly issuer: string | null
  readonly anchors: InvoiceAnchors
  /** The weakest confidence among the bound fields. */
  readonly confidence: InvoiceConfidence
  readonly origin: InvoiceOrigin
  /** Recoverable defects: a field the document omitted, an amount that did not parse. */
  readonly warnings: readonly string[]
}

const STRUCTURED: readonly InvoiceAnchor[] = ["factur-x", "cii-xml", "ubl-xml"]

export function isStructuredAnchor(anchor: InvoiceAnchor): boolean {
  return STRUCTURED.includes(anchor)
}

/** True when the amount and reference both came from a parsed document rather than a guess. */
export function isStructuredInvoice(invoice: ExtractedInvoice): boolean {
  const { amount, reference } = invoice.anchors
  return (
    amount !== undefined &&
    reference !== undefined &&
    isStructuredAnchor(amount) &&
    isStructuredAnchor(reference)
  )
}
