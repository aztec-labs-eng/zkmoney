/**
 * Turns raw RFC 822 bytes into one invoice, or nothing.
 *
 * Structured attachments are tried first and in preference order, because they are deterministic
 * and, under the EU e-invoicing mandates, increasingly the normal case: a standalone EN 16931 XML
 * attachment, then XML embedded in a PDF/A-3 (ZUGFeRD / Factur-X). The subject-and-body heuristic
 * only runs when no such document is present, and its results are marked as guesses.
 */

import {
  decodeEncodedWords,
  decodeTextPart,
  headerValue,
  leafParts,
  parseMessage,
  type MimePart,
} from "./mime"
import { readEmbeddedFiles } from "./pdfEmbedded"
import { readEInvoice, type EInvoiceFields } from "./einvoice"
import { extractHeuristic } from "./heuristic"
import { decodeXmlEntities, parseXml } from "./xml"
import type { ExtractedInvoice, InvoiceMethod, InvoiceOrigin } from "./types"

/** Filenames the e-invoicing profiles mandate, tried before any other XML in the message. */
const KNOWN_XML_NAMES = [
  "factur-x.xml",
  "zugferd-invoice.xml",
  "xrechnung.xml",
  "order-x.xml",
  "ubl-invoice.xml",
]

export async function extractInvoice(raw: Uint8Array): Promise<ExtractedInvoice | null> {
  const message = parseMessage(raw)
  const leaves = leafParts(message)

  for (const part of sortByKnownName(leaves.filter(isXmlPart))) {
    const fields = readEInvoice(parseXml(part.body))
    if (fields) {
      return toResult(fields, false, { filename: part.filename, mediaType: part.mediaType }, [])
    }
  }

  for (const part of leaves.filter(isPdfPart)) {
    const found = await extractFromPdfPart(part)
    if (found) return found
  }

  return heuristicResult(message, leaves)
}

async function extractFromPdfPart(part: MimePart): Promise<ExtractedInvoice | null> {
  const { files, warnings } = await readEmbeddedFiles(part.body)
  for (const file of files) {
    if (!isXmlFile(file.name, file.mediaType)) continue
    const fields = readEInvoice(parseXml(file.bytes))
    if (!fields) continue
    const origin: InvoiceOrigin = {
      filename: file.name,
      mediaType: file.mediaType ?? "application/xml",
      containerFilename: part.filename ?? undefined,
    }
    return toResult(fields, true, origin, warnings)
  }
  return null
}

function heuristicResult(message: MimePart, leaves: MimePart[]): ExtractedInvoice | null {
  const guess = extractHeuristic({
    subject: decodeHeader(message, "subject"),
    from: decodeHeader(message, "from"),
    body: textBody(leaves),
  })
  if (!guess) return null

  return {
    method: "heuristic",
    confidence: "low",
    issuer: guess.issuer,
    reference: guess.reference,
    totalAmount: guess.totalAmount,
    currency: guess.currency,
    dueDate: guess.dueDate,
    issueDate: null,
    origin: { filename: null, mediaType: "text/plain" },
    warnings: guess.warnings,
  }
}

function toResult(
  fields: EInvoiceFields,
  fromPdf: boolean,
  origin: InvoiceOrigin,
  containerWarnings: string[],
): ExtractedInvoice {
  const method: InvoiceMethod =
    fields.format === "ubl" ? "ubl-xml" : fromPdf ? "factur-x" : "cii-xml"
  const complete = Boolean(fields.reference && fields.totalAmount && fields.currency)
  return {
    method,
    confidence: complete ? "high" : "medium",
    issuer: fields.issuer,
    reference: fields.reference,
    totalAmount: fields.totalAmount,
    currency: fields.currency,
    dueDate: fields.dueDate,
    issueDate: fields.issueDate,
    origin,
    warnings: [...containerWarnings, ...fields.warnings],
  }
}

function decodeHeader(part: MimePart, name: string): string | null {
  const value = headerValue(part, name)
  return value === null ? null : decodeEncodedWords(value)
}

function isXmlPart(part: MimePart): boolean {
  return isXmlFile(part.filename, part.mediaType)
}

function isXmlFile(filename: string | null, mediaType: string | null): boolean {
  const type = mediaType?.toLowerCase() ?? ""
  if (type === "text/xml" || type === "application/xml" || type.endsWith("+xml")) return true
  return Boolean(filename?.toLowerCase().endsWith(".xml"))
}

function isPdfPart(part: MimePart): boolean {
  return (
    part.mediaType === "application/pdf" || Boolean(part.filename?.toLowerCase().endsWith(".pdf"))
  )
}

function sortByKnownName(parts: MimePart[]): MimePart[] {
  const rank = (part: MimePart) =>
    KNOWN_XML_NAMES.includes(part.filename?.toLowerCase() ?? "") ? 0 : 1
  return [...parts].sort((a, b) => rank(a) - rank(b))
}

function textBody(leaves: MimePart[]): string | null {
  const plain = leaves.find(
    (part) => part.mediaType === "text/plain" && part.disposition !== "attachment",
  )
  if (plain) return decodeTextPart(plain)
  const html = leaves.find(
    (part) => part.mediaType === "text/html" && part.disposition !== "attachment",
  )
  return html ? htmlToText(decodeTextPart(html)) : null
}

/** The named entities beyond XML's five that a money-bearing HTML body actually uses. */
const HTML_ENTITIES: Record<string, string> = { nbsp: " ", euro: "€", pound: "£", yen: "¥" }

export function htmlToText(html: string): string {
  return decodeXmlEntities(
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]*>/g, " ")
      .replace(
        /&(nbsp|euro|pound|yen);/gi,
        (whole, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? whole,
      ),
  ).replace(/[ \t]+/g, " ")
}
