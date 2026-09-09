/**
 * Scores the reader against what the invoices themselves say.
 *
 * A refusal is not a wrong answer and the two are never added together. A reader that declines to
 * guess costs a payer a manual entry; a reader that returns the gross when the buyer owes the
 * remainder costs them the difference. Only the second is a defect this measurement is trying to
 * find, so `match`, `mismatch` and `refused` are three columns and stay three columns.
 *
 * Two gates sit between `classify()` and a figure a payer is shown, and they are measured
 * separately because they are the whole of the difference between the two rates anyone quotes:
 *
 * - the glyph gate, which drops a page whose font the text reader could not follow;
 * - `MIN_MARGIN`, which drops a pick the classifier could not separate from a rival, and which the
 *   circuit asserts, so a pick under it can never become a proof.
 *
 * `classify()` returning non-null is therefore a strictly larger set than the pipeline's answer,
 * and quoting the first as the reader's rate counts figures no payer will ever be shown.
 */

import { ambiguous, candidates, classify, decimal, documentCurrency } from "@obsidion/mail-core"
import { payoutInBody } from "@obsidion/mail-core"
import { readEInvoice } from "../../../src/invoice/einvoice"
import { readEmbeddedFiles } from "../../../src/invoice/pdfEmbedded"
import { readPdfText } from "../../../src/invoice/pdfText"
import { parseXml } from "../../../src/invoice/xml"
import { embeddedFilesByXref, readPdfByXref } from "./xref"
import { readTruth, type Truth } from "./truth"

/** Mirrors `READABLE_GLYPHS` in `src/invoice/total.ts`, which is where the gate is applied. */
export const READABLE_GLYPHS = 0.9

export type Outcome = "match" | "mismatch" | "refused" | "no-truth"

/** Why a document produced no answer. Ordered from the earliest stage to the latest. */
export type Refusal =
  | "pdf-unreadable"
  | "no-text"
  | "glyph-gate"
  | "no-currency"
  | "no-candidates"
  | "margin"

/**
 * Why an answer was wrong.
 *
 * `prepayment` means the reader returned the document's own gross while BT-115 is lower — the right
 * arithmetic answering the wrong question. `label` means it returned some other figure on the page.
 * `unreadable` means the glyphs mostly did not map, so the figure is an artefact of the font and not
 * a ranking decision at all. The three want different fixes, which is why they are counted apart.
 */
export type Cause = "prepayment" | "currency" | "label" | "unreadable" | "other"

export interface Measured {
  file: string
  truth: Truth | null
  /** The attachment the truth came from, when it came from one. */
  truthSource: string | null
  /** Object numbers defined more than once in the raw bytes. */
  shadowed: number[]
  /** True when the cross-reference could not be followed and object discovery fell back to scanning. */
  scanFallback: boolean
  /** What `readEmbeddedFiles` + `readEInvoice` reach, for costing the scanning bug. Null when nothing. */
  shippedXmlAmount: string | null

  pages: number
  chars: number
  unmapped: number
  currency: string | null
  candidateCount: number

  /** What `classify()` said, before any gate. */
  raw: { amount: string; currency: string; margin: number } | null
  /** True when the page passed the glyph gate. */
  readable: boolean
  /** What the pipeline would show a payer: `classify()` past both gates. */
  answer: { amount: string; currency: string; margin: number } | null

  /** Scored on what a payer is shown. This is the reader's accuracy. */
  outcome: Outcome
  refusal: Refusal | null
  cause: Cause | null

  /**
   * Scored on `classify()` alone, gates ignored.
   *
   * The classifier's own accuracy, which is what a change to the model moves. A pick the margin
   * gate caught is still a pick the model got wrong, and counting only the gated answers hides it
   * behind a refusal.
   */
  rawOutcome: Outcome
  rawCause: Cause | null
  /**
   * True when the payable amount appears among the page's candidate figures at all.
   *
   * The ceiling on any re-ranking. A document whose page rounds differently from its XML, or whose
   * payable is simply not printed, cannot be got right by choosing better among the figures that
   * are there — no weighting reaches a number that is not a candidate.
   */
  truthOnPage: boolean
  /** The payout destination the reader found on the page, for scoring BT-84. */
  foundPayee: string | null
  payeeOutcome: Outcome
}

/** The authoritative record for one document, as stored in `truth.json`. */
export interface TruthRecord {
  amount: string | null
  currency: string | null
  payee: string | null
  grandTotal?: string | null
  prepaid?: string | null
  /** `xml` when lifted from embedded EN 16931; `manual` when a human entered it. */
  origin: "xml" | "manual"
  /** The embedded attachment it came from, when it came from one. */
  source?: string | null
  syntax?: "cii" | "ubl"
  note?: string
}

/**
 * The invoice XML inside a PDF, resolved through the cross-reference table.
 *
 * `readEmbeddedFiles` in `src/` scans for object headers and lets the last definition win, which a
 * PDF carrying other PDFs shadows. See `xref.ts`.
 */
export async function truthFromPdf(
  pdf: Uint8Array,
): Promise<{ truth: Truth | null; source: string | null; shadowed: number[]; scanFallback: boolean }> {
  const document = await readPdfByXref(pdf)
  const files = await embeddedFilesByXref(document)
  for (const file of files) {
    if (!looksLikeXml(file)) continue
    const truth = readTruth(file.bytes)
    if (truth?.amount) {
      return {
        truth,
        source: file.name,
        shadowed: document.shadowed,
        scanFallback: document.usedScanFallback,
      }
    }
  }
  return {
    truth: null,
    source: null,
    shadowed: document.shadowed,
    scanFallback: document.usedScanFallback,
  }
}

/**
 * The same lookup as `truthFromPdf`, but through the shipped reader.
 *
 * Reported beside the truth so the cost of the scanning bug is a number rather than an assertion:
 * a document whose XML only the cross-reference reaches is one the extension currently reads as
 * having no e-invoice at all, and silently falls back to guessing at the page.
 */
export async function shippedReaderAmount(pdf: Uint8Array): Promise<string | null> {
  const { files } = await readEmbeddedFiles(pdf)
  for (const file of files) {
    if (!looksLikeXml(file)) continue
    const fields = readEInvoice(parseXml(file.bytes))
    if (fields?.totalAmount) return fields.totalAmount
  }
  return null
}

function looksLikeXml(file: { name: string; mediaType: string | null; bytes: Uint8Array }): boolean {
  if (file.mediaType?.toLowerCase().includes("xml")) return true
  if (/\.xml$/i.test(file.name)) return true
  // A producer that labels neither still starts the payload with a declaration or an element.
  const head = String.fromCharCode(...file.bytes.subarray(0, 64)).trimStart()
  return head.startsWith("<")
}

/** Runs the reader over one PDF and scores it, given whatever truth is known for it. */
export async function measurePdf(
  file: string,
  pdf: Uint8Array,
  record: TruthRecord | null,
  shadow: { shadowed: number[]; scanFallback: boolean },
): Promise<Measured> {
  let text = ""
  let pages = 0
  let unmapped = 0
  let broke = false
  try {
    const read = await readPdfText(pdf)
    text = read.text
    pages = read.pages
    unmapped = read.unmapped
  } catch {
    broke = true
  }

  const currency = documentCurrency(text)
  const found = candidates(text)
  const pick = classify(text)
  const readable = !broke && unmapped <= (text.length + unmapped) * (1 - READABLE_GLYPHS)
  const answer = readable && pick && !ambiguous(pick) ? pick : null

  const raw = pick
    ? { amount: decimal(pick.cents), currency: pick.currency, margin: pick.margin }
    : null
  const shown = answer
    ? { amount: decimal(answer.cents), currency: answer.currency, margin: answer.margin }
    : null

  const refusal: Refusal | null = shown
    ? null
    : broke
      ? "pdf-unreadable"
      : text.length === 0
        ? "no-text"
        : !readable
          ? "glyph-gate"
          : !currency
            ? "no-currency"
            : found.length === 0
              ? "no-candidates"
              : "margin"

  const truth = record ? recordAsTruth(record) : null
  const agrees = (said: { amount: string; currency: string }): boolean =>
    said.amount === record!.amount && said.currency === record!.currency

  const outcome: Outcome = !record
    ? "no-truth"
    : !shown
      ? "refused"
      : agrees(shown)
        ? "match"
        : "mismatch"

  const rawOutcome: Outcome = !record
    ? "no-truth"
    : !raw
      ? "refused"
      : agrees(raw)
        ? "match"
        : "mismatch"

  const shippedXmlAmount = await shippedReaderAmount(pdf).catch(() => null)
  const foundPayee = payeeOnPage(text)
  const payeeOutcome: Outcome = !record?.payee
    ? "no-truth"
    : !foundPayee
      ? "refused"
      : foundPayee === record.payee
        ? "match"
        : "mismatch"

  return {
    file,
    truth,
    truthSource: record?.source ?? null,
    shadowed: shadow.shadowed,
    scanFallback: shadow.scanFallback,
    shippedXmlAmount,
    pages,
    chars: text.length,
    unmapped,
    currency,
    candidateCount: found.length,
    raw,
    readable,
    answer: shown,
    outcome,
    refusal,
    cause: outcome === "mismatch" ? causeOf(shown!, record!, readable) : null,
    rawOutcome,
    rawCause: rawOutcome === "mismatch" ? causeOf(raw!, record!, readable) : null,
    truthOnPage: Boolean(record?.amount) && found.some((c) => decimal(c.cents) === record!.amount),
    foundPayee,
    payeeOutcome,
  }
}

function payeeOnPage(text: string): string | null {
  const hints = payoutInBody(text)
  return hints?.iban ? hints.iban.value.replace(/\s+/g, "").toUpperCase() : null
}

function recordAsTruth(record: TruthRecord): Truth {
  return {
    amount: record.amount,
    grandTotal: record.grandTotal ?? null,
    prepaid: record.prepaid ?? null,
    currency: record.currency,
    payee: record.payee,
    syntax: record.syntax ?? "cii",
  }
}

/**
 * Why a wrong answer was wrong.
 *
 * `prepayment` is checked first and is the one that matters: the figure the reader returned is the
 * document's own gross, so the reader found the right arithmetic and the wrong question. It is
 * separated from `label` — a figure that is neither the payable nor the gross — because the two
 * want different fixes, and from `currency`, which is a wrong denomination rather than a wrong
 * number.
 */
function causeOf(
  said: { amount: string; currency: string },
  record: TruthRecord,
  readable: boolean,
): Cause {
  if (!readable) return "unreadable"
  if (record.currency && said.currency !== record.currency) return "currency"
  if (record.grandTotal && record.grandTotal !== record.amount && said.amount === record.grandTotal) {
    return "prepayment"
  }
  return "label"
}
