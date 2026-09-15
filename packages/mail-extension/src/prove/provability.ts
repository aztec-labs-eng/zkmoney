/**
 * Whether the proofs the pay page needs can close, decided before a minute of proving is spent.
 *
 * Runs the same mirrors the lanes plan with — the leaf planner, the leaf sweep, the stream locator,
 * the page scanner — over what a verdict already holds, and names what would refuse. No proving and
 * no network, and the work is bounded: the leaf budget caps the whole body at `MAX_BODY_BYTES`, and
 * a body over it is refused before its PDF is read.
 *
 * `full`: every proof can close. `partial`: the leaves prove the signed body, but the figure or the
 * account stays a reading — the reasons say which and why. `none`: no proof is worth starting.
 */

import {
  ambiguous,
  binaryToBytes,
  candidates,
  canonicalizeBody,
  classify,
  documentCurrency,
  type Canonicalization,
} from "@obsidion/mail-core"

import { pdfParts, payoutOf, readableText, totalOf, type Total } from "../invoice/total"
import { readPdfText } from "../invoice/pdfText"
import { planPages, planBoundStreams, type PagePlan } from "./attachment"
import { planObjects } from "./objects/plan"
import { levelsToFit, rootsAfter } from "./page/fold"
import { assertTableFits, tableCommit } from "./page/font"
import { bodySweep } from "./tree/candidates"
import { MAX_CANDIDATES, MAX_INVOICE_LEAVES } from "./tree/constants"
import { modulusOf } from "./tree/dkim"
import { planLeaves, type LeafPlan } from "./tree/plan"
import { planBoundLeaves } from "./tree/boundOrchestrate"
import { pdfPayload, pdfEnvelope, type PdfPayload } from "./tree/payload"
import { assertSignedPdfMime } from "./tree/mimeAnchor"
import { planLinks } from "./inflate/chain"
import { parseDeflate } from "./inflate/parse"
import { findSender, senderDomainOf } from "./tree/sender"
import { stampCurrency } from "./tree/score"
import type { CandidateRecord } from "./tree/sweep"
import { MAX_PAGE_ROOTS } from "./tree/witness"
import { leafWindow } from "./tree/window"
import { HALO_BACK } from "./tree/constants"

export type ProvabilityLevel = "full" | "partial" | "none"

export interface Provability {
  level: ProvabilityLevel
  /** One short line each, in the order the checks ran. Empty only for `full`. */
  reasons: string[]
}

export interface ProvabilityInput {
  /** `verified-and-aligned`. Only then is the signed body the supplier's own word. */
  aligned: boolean
  /** The header block as delivered. */
  headers: string
  /** The winning DKIM signature's actual canonical header preimage, including outer MIME type. */
  signedHeader?: string
  /** The bytes `bh=` covers, one character per byte, as the verifier reproduced them. */
  signedBody: string | null
  /** The body half of the winning signature's `c=`: the leaves hash the canonical bytes. */
  canonicalization: Canonicalization
  /** The winning signature's key, SPKI. Checked against the widths the escrow verifies. */
  signingKey?: Uint8Array | null
}

/** What the escrow settles. */
export const SETTLEABLE_CURRENCIES: readonly string[] = ["GBP", "USD", "EUR"]

/**
 * Verifications `deposit_with_pdf_invoice` pays beside the body's leaves: the inflate proof, the
 * objects proof and every root slot, filled or not (`circuits/invoiceTree/ECCVM.md`). The
 * transaction holds about nineteen in all, and `MAX_INVOICE_LEAVES` is that budget with its margin.
 */
export const PDF_PROOF_SLOTS = 2 + 2 * MAX_PAGE_ROOTS

/** The leaf sweep packs an ISO code big-endian into one number. */
const packedCurrency = (code: string): number =>
  [...code].reduce((acc, c) => acc * 256 + c.charCodeAt(0), 0)

class Triage {
  private worst: ProvabilityLevel = "full"
  readonly reasons: string[] = []

  say(level: "partial" | "none", reason: string): void {
    this.reasons.push(reason)
    if (level === "none" || this.worst === "full") this.worst = level
  }

  get level(): ProvabilityLevel {
    return this.worst
  }

  done(): Provability {
    return { level: this.level, reasons: this.reasons }
  }
}

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export async function triageProvability(input: ProvabilityInput): Promise<Provability> {
  const out = new Triage()
  if (!input.signedBody) {
    out.say("none", "no signature covers the body, so there are no signed bytes to prove")
    return out.done()
  }
  if (!input.aligned) {
    out.say("none", "the signature is not the sender's own, so a proof would bind nobody")
    return out.done()
  }
  if (input.signingKey) {
    const refused = await modulusOf(input.signingKey).then(() => null, text)
    if (refused) {
      out.say("none", refused)
      return out.done()
    }
  }

  const canonical = canonicalizeBody(input.signedBody, input.canonicalization)
  const body = binaryToBytes(canonical)
  // First, because it bounds everything after it: a body the leaves cannot hold is refused before
  // its PDF is read, so no scan below runs over more than `MAX_BODY_BYTES`.
  let payload: PdfPayload | null = null
  try {
    payload = pdfPayload(input.headers, body)
    if (payload) {
      pdfEnvelope(body, payload)
      assertSignedPdfMime(input.signedHeader ?? "", input.headers)
    }
  } catch (error) {
    // There is no signed-body proof for an envelope outside the bound PDF profile. Continuing
    // with a partial reading would admit a job whose first proof is already known to refuse.
    out.say("none", text(error))
    return out.done()
  }
  const plan = planBody(body, out, payload)
  if (!plan) return out.done()

  const total = await totalOf(input.headers, canonical)
  if (!total) {
    out.say("none", await whyNoTotal(input.headers, canonical))
    return out.done()
  }
  if (!SETTLEABLE_CURRENCIES.includes(total.currency)) {
    out.say("none", `the invoice is in ${total.currency}, which the escrow does not settle`)
    return out.done()
  }

  const payout = await payoutOf(input.headers, canonical)

  if (total.source === "text") checkTextFigure(body, plan, total, out)

  const pdf = pdfParts(input.headers, canonical)[0] ?? null
  const fromPdf = total.source === "pdf" || payout?.source === "pdf"
  let pages: PagePlan | null = null
  if (fromPdf) {
    if (!pdf) {
      out.say("partial", "the reading came from a PDF the signed body does not carry")
    } else {
      pages = await checkPdf(body, plan, pdf, total, payout?.source === "pdf", out)
    }
  }
  await checkSender(input.headers, body, plan, pdf, pages, out)
  return out.done()
}

/**
 * The selected invoice prints the From domain after an '@'. PDF transport claims publish no
 * sender, so cover text cannot fill a missing PDF identity. Text-only invoices use their body.
 */
async function checkSender(
  headers: string,
  body: Uint8Array,
  plan: LeafPlan,
  pdf: Uint8Array | null,
  pages: PagePlan | null,
  out: Triage,
): Promise<void> {
  const domain = senderDomainOf(headers)
  if (!domain) {
    out.say("none", "the From header names no domain the escrow can bind")
    return
  }
  const inBody =
    !pdf &&
    plan.chunks.some(
      (chunk) =>
        chunk.kind !== "base64" &&
        findSender(leafWindow(body, chunk), HALO_BACK + chunk.len, domain) !== null,
    )
  if (inBody) return
  if (pdf) {
    const planned = pages ?? (await planPages(pdf, domain).catch(() => null))
    const drawn = planned?.pages.some((page) =>
      page.leaves.some(
        (leaf) => findSender(leaf.textWindow, HALO_BACK + leaf.scan.text.length, domain) !== null,
      ),
    )
    if (drawn) return
  }
  out.say("none", `the invoice does not print @${domain}, which the escrow requires`)
}

/** The leaves the body takes, or why it takes none the escrow verifies. */
function planBody(
  body: Uint8Array,
  out: Triage,
  payload: PdfPayload | null = null,
): LeafPlan | null {
  try {
    return payload ? planBoundLeaves(body, payload) : planLeaves(body)
  } catch (error) {
    const needs = /needs (\d+) leaves/.exec(text(error))?.[1]
    out.say(
      "none",
      needs
        ? `the message needs ${needs} leaves; the escrow verifies ${MAX_INVOICE_LEAVES}`
        : `the message body cannot be cut into leaves: ${text(error)}`,
    )
    return null
  }
}

/** The reader's own refusal, in its words. Mirrors the gates `totalOf` applies. */
async function whyNoTotal(headers: string, body: string): Promise<string> {
  const rival = "the reader could not separate the total from a rival figure"
  const pdfs = pdfParts(headers, body)
  const fromText = pdfs.length === 0 ? classify(readableText(headers, body)) : null
  if (pdfs.length === 0) {
    return fromText && ambiguous(fromText) ? rival : "the message names no payable total"
  }
  let reason = "the PDF names no payable total"
  for (const pdf of pdfs) {
    const read = await readPdfText(pdf)
    const glyphs = read.text.length + read.unmapped
    if (glyphs > 0 && read.unmapped / glyphs > 0.1) {
      return `the PDF's glyphs mostly did not map, so the reader could not follow its font`
    }
    if (!documentCurrency(read.text)) {
      reason = "the PDF names no one currency"
      continue
    }
    const pick = classify(read.text)
    if (!pick) return "the PDF prints figures but no payable total"
    if (ambiguous(pick)) return rival
  }
  return fromText && ambiguous(fromText) ? rival : reason
}

/**
 * The leaves' own sweep over the signed bytes, bare figures stamped with the body's one currency
 * as the escrow stamps them, or why they have no witness.
 */
function leafFigures(body: Uint8Array, plan: LeafPlan, out: Triage): CandidateRecord[] | null {
  try {
    const swept = bodySweep(body, plan)
    return stampCurrency(swept.records, swept.currencyMask)
  } catch (error) {
    const message = text(error)
    if (/over the escrow's/.test(message)) {
      out.say(
        "none",
        `the body carries more than ${MAX_CANDIDATES} currency figures, over the escrow's`,
      )
    } else {
      out.say("none", "a chunk of the body carries more currency figures than a leaf admits")
    }
    return null
  }
}

/** A total read from the text parts has to be one the leaves swept out of the same bytes. */
function checkTextFigure(body: Uint8Array, plan: LeafPlan, total: Total, out: Triage): void {
  const found = leafFigures(body, plan, out)
  if (found === null) return
  if (hasFigure(found, total)) return
  out.say(
    "partial",
    found.length === 0
      ? "the leaves read no currency figure"
      : `the leaves read ${found.length} figures, but not the total the reader picked`,
  )
}

const hasFigure = (found: readonly CandidateRecord[], total: Total): boolean =>
  found.some((c) => c.minor === total.cents && c.currency === packedCurrency(total.currency))

/** The attachment lanes over the first PDF: the stream located, every page scanned and within budget. */
async function checkPdf(
  body: Uint8Array,
  plan: LeafPlan,
  pdf: Uint8Array,
  total: Total,
  accountFromPdf: boolean,
  out: Triage,
): Promise<PagePlan | null> {
  const stays = accountFromPdf && total.source !== "pdf" ? "the account" : "the figure"
  // The body folds in the browser to one proof; each page contributes one stream and one root.
  const streams = await planBoundStreams(pdf).catch((error) => {
    out.say("partial", `the reader could not follow the PDF's content streams: ${text(error)}`)
    return null
  })
  if (!streams) return null
  for (const problem of streams.problems) out.say("partial", problem)
  if (streams.located.length === 0)
    out.say("partial", "the PDF has no Flate content stream to prove")
  for (const [{ stream }, i] of streams.located.map((value, i) => [value, i] as const)) {
    if (stream.page !== i || stream.part !== 0)
      out.say("partial", "every proved PDF page requires exactly one authenticated stream")
    try {
      planLinks(parseDeflate(stream.bytes))
    } catch (error) {
      out.say(
        "partial",
        `page ${stream.page}'s inflate proof cannot read the stream: ${text(error)}`,
      )
    }
  }

  let pages: PagePlan
  try {
    pages = await planPages(pdf)
    for (const page of pages.pages) assertTableFits(page.table)
  } catch (error) {
    out.say("partial", `the page proof cannot read the PDF: ${text(error)}`)
    return null
  }
  for (const open of pages.open) out.say("partial", open)
  if (pages.pages.length === 0) {
    out.say("partial", "the PDF has no page the reader can inflate")
    return pages
  }

  // The objects walk: its leaves, nodes and root are one verification in the transaction, counted in
  // `PDF_PROOF_SLOTS`, and the escrow holds every page root to the table it publishes.
  const objects = await planObjects(pdf).catch((error) => {
    out.say("partial", `the objects proof cannot walk the PDF: ${text(error)}`)
    return null
  })
  if (objects && pages.pages.some((p) => tableCommit(p.table) !== objects.fontsCommit)) {
    out.say("partial", "the page proofs read a font table the objects proof does not publish")
  }
  if (objects && objects.contents.length !== pages.pages.length) {
    out.say("partial", "the objects proof and the page proofs count the pages differently")
  }

  const counts = pages.pages.map((p) => p.leaves.length)
  if (levelsToFit(counts, MAX_PAGE_ROOTS) === null) {
    const leaves = counts.reduce((n, c) => n + c, 0)
    const roots = rootsAfter(counts, Math.ceil(Math.log2(Math.max(1, ...counts))))
    out.say(
      "partial",
      `the PDF's ${counts.length} pages need ${leaves} leaves, which fold to ${roots} roots; ` +
        `the escrow verifies ${MAX_PAGE_ROOTS}`,
    )
  }

  const unmapped = pages.pages.reduce(
    (n, p) => n + p.leaves.reduce((m, leaf) => m + leaf.scan.unmapped, 0),
    0,
  )
  if (unmapped > 0) {
    out.say("partial", `the page draws ${unmapped} glyphs the font table cannot read`)
  }

  // The pages' marks together are the document's, as the escrow reads a bare figure's currency.
  const documentMask = pages.pages.reduce(
    (mask, p) => p.leaves.reduce((m, leaf) => m | leaf.currencyMask, mask),
    0,
  )
  const found = stampCurrency(
    pages.pages.flatMap((p) => p.leaves.flatMap((leaf) => leaf.candidates)),
    documentMask,
  )
  if (found.length === 0) {
    const read = candidates((await readPdfText(pdf)).text)
    out.say(
      "partial",
      read.length > 0
        ? "the reader finds a figure the page sweep does not"
        : `the page proof reads no currency figure, so ${stays} stays read`,
    )
    return pages
  }
  if (total.source === "pdf" && !hasFigure(found, total)) {
    out.say(
      "partial",
      `the page proof reads ${found.length} figures, but not the total the reader picked`,
    )
  }
  return pages
}
