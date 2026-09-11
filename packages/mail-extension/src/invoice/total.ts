/**
 * The payable total of a signed message, from the text parts first and an attached PDF second.
 *
 * Text first because that is where the referent is: the signed bytes decode to it under tables
 * fixed by standards, so the figure is a function of what the sender signed. A PDF's
 * glyph-to-character mapping is data the producer chose, so a figure read off a page says what the
 * document claims it prints. Weaker, and the only figure an invoice carrying its total on the
 * document alone ever offers.
 */

import {
  ambiguous,
  candidates,
  classify,
  decimal,
  decimalScore,
  documentCurrency,
  features,
  payoutInBody,
  score,
  type PayoutHints,
  type Pick,
} from "@obsidion/mail-core"
import { binaryToBytes } from "./bytes"
import { htmlToText } from "./extract"
import { decodeTextPart, leafParts, parseMessage } from "./mime"
import { findPayee, type Payee } from "./payee"
import { readPdfText } from "./pdfText"

export interface Total extends Pick {
  /** Which artifact the figure came from. A PDF total is worth saying out loud. */
  source: "text" | "pdf"
  /**
   * Every distinct figure the sweep found in that same artifact, largest first.
   *
   * The pick is one of these. Showing the set is what makes the choice inspectable rather than
   * asserted: a payer who can see the rivals can see why the total is the total.
   */
  figures: Figure[]
}

export interface Figure {
  cents: bigint
  currency: string
}

/**
 * The signed text parts, transfer-decoded with tags and entities resolved.
 *
 * Walks the whole part tree rather than splitting the top boundary once: a forwarded invoice nests
 * multipart/alternative inside multipart/mixed, and a single split reaches only the container,
 * which is not a text part and is skipped. That reads as an invoice with no figures in it.
 */
export function readableText(headers: string, signedBody: string): string {
  return signedParts(headers, signedBody)
    .filter((part) => part.mediaType.startsWith("text/") && part.disposition !== "attachment")
    .map((part) => htmlToText(decodeTextPart(part)))
    .join("\n")
}

function signedParts(headers: string, signedBody: string) {
  return leafParts(parseMessage(binaryToBytes(`${headers}\r\n\r\n${signedBody}`)))
}

/**
 * A pick this reader will stand behind, or nothing.
 *
 * Two refusals, both of which a real corpus produces and neither of which is rare.
 *
 * A pick under `MIN_MARGIN` is one the classifier could not separate from a rival, and it is what
 * the circuit refuses too — showing it would put a figure in front of a payer that no proof will
 * ever carry.
 *
 * A page whose glyphs mostly did not map is not an invoice that says something surprising, it is a
 * font the reader could not follow. Measured on a public corpus: one invoice yielded 442
 * characters of mojibake against 584 unmapped glyphs and a confident "USD 0.01". A wrong total
 * shown confidently is worse than no total, so the bar is that most of the page mapped.
 */
const READABLE_GLYPHS = 0.9

export async function totalOf(headers: string, signedBody: string): Promise<Total | null> {
  const text = readableText(headers, signedBody)
  const fromText = classify(text)
  if (fromText && !ambiguous(fromText)) {
    return { ...fromText, source: "text", figures: figuresIn(text) }
  }

  for (const pdf of pdfParts(headers, signedBody)) {
    const read = await readPdfText(pdf)
    if (read.unmapped > (read.text.length + read.unmapped) * (1 - READABLE_GLYPHS)) continue
    const pick = classify(read.text)
    if (pick && !ambiguous(pick)) return { ...pick, source: "pdf", figures: figuresIn(read.text) }
  }
  return null
}

/** The sweep's own set, deduplicated and largest first. The same figure twice is one figure. */
function figuresIn(body: string): Figure[] {
  const held = new Map<string, Figure>()
  for (const found of candidates(body)) {
    held.set(`${found.currency} ${found.cents}`, { cents: found.cents, currency: found.currency })
  }
  return [...held.values()].sort((a, b) => (a.cents === b.cents ? 0 : a.cents > b.cents ? -1 : 1))
}

/** PDF attachments of the signed body, transfer-decoded. */
export function pdfParts(headers: string, signedBody: string): Uint8Array[] {
  return signedParts(headers, signedBody)
    .filter((part) => part.mediaType === "application/pdf")
    .map((part) => part.body)
}

export interface Payout extends PayoutHints {
  /** Which artifact named the destination. */
  source: "text" | "pdf"
}

/**
 * Where the invoice says to pay, from the text parts first and an attached PDF second.
 *
 * A UK invoice usually prints its remittance block on the document and not in the covering mail,
 * so the PDF is the ordinary case here rather than the fallback it is for the total.
 */
/** Who the document says to pay, read the way `payoutOf` reads where: the text, then any PDF. */
export async function payeeOf(
  headers: string,
  signedBody: string,
): Promise<(Payee & { source: "text" | "pdf" }) | null> {
  const fromText = findPayee(readableText(headers, signedBody))
  if (fromText?.address) return { ...fromText, source: "text" }
  // A signature names the supplier and seldom its address; the invoice prints both.
  for (const pdf of pdfParts(headers, signedBody)) {
    const found = findPayee((await readPdfText(pdf)).text)
    if (found && (found.address || !fromText)) return { ...found, source: "pdf" }
  }
  return fromText ? { ...fromText, source: "text" } : null
}

export async function payoutOf(headers: string, signedBody: string): Promise<Payout | null> {
  const fromText = payoutInBody(readableText(headers, signedBody))
  if (fromText) return { ...fromText, source: "text" }

  for (const pdf of pdfParts(headers, signedBody)) {
    const found = payoutInBody((await readPdfText(pdf)).text)
    if (found) return { ...found, source: "pdf" }
  }
  return null
}

/**
 * What the parse saw, for reading in the card.
 *
 * "No payable total found" has one wording and a dozen causes: a part tree that was never walked,
 * a transfer encoding left undecoded, an entity that hid the currency symbol, or a body that
 * genuinely prints no figure. Printing the shape is what stops that being a conversation.
 */
/** Enough of a page to argue about a score, short enough to read. */
const PDF_TEXT_MAX = 4000

/**
 * Every candidate with the features it scored on.
 *
 * A pick is a ranking, so "why that figure" is only answerable against the whole list: which figure
 * carried the label, which one the others added up to, and by how much the winner won.
 */
/**
 * The figures, or why there are none.
 *
 * A body yields nothing when it names no currency or names two, and that is invisible from the
 * figure count alone. Offsets are here because two figures at the same value score differently by
 * position and the pick is otherwise impossible to argue with.
 */
function figureLine(text: string): string {
  const found = candidates(text)
  const currency = documentCurrency(text)
  if (!currency) return "no figures: the text names no one currency"
  if (!found.length) return `no figures, though the text is in ${currency}`
  return `${currency} figures: ${found.map((c) => `${decimal(c.cents)}@${c.offset}`).join(", ")}`
}

function scores(text: string): string[] {
  const found = candidates(text)
  return found.map((c, index) => {
    const f = features(text, found, index)
    return (
      `  ${c.currency} ${decimal(c.cents)}@${c.offset} ` +
      `repeats ${f.repeats} label ${f.label} max ${f.isMax} ` +
      `pair ${f.pairSum} all ${f.allSum} emph ${f.emph} = ${decimalScore(score(f))}`
    )
  })
}

export async function parseTrace(headers: string, signedBody: string): Promise<string[]> {
  const parts = signedParts(headers, signedBody)
  const out = parts.map(
    (p) =>
      `part ${p.mediaType}` +
      `${p.disposition ? ` (${p.disposition})` : ""}` +
      ` ${p.transferEncoding}, ${p.body.length} bytes` +
      `${p.charset ? `, ${p.charset}` : ""}`,
  )
  if (parts.length === 0) out.push("no parts: the body did not split into any")

  const text = readableText(headers, signedBody)
  out.push(`readable text ${text.length} chars`)

  out.push(figureLine(text))
  out.push(...scores(text))
  const pick = classify(text)
  out.push(
    pick
      ? `picked ${pick.currency} ${decimal(pick.cents)} by ${decimalScore(pick.margin)}`
      : "no pick",
  )

  for (const pdf of pdfParts(headers, signedBody)) {
    const read = await readPdfText(pdf)
    const pdfPick = classify(read.text)
    out.push(
      `pdf ${pdf.length} bytes -> ${read.pages} page${read.pages === 1 ? "" : "s"}, ` +
        `${read.text.length} chars` +
        // A page of glyphs no encoding mapped reads as a page with no figures on it, and the two
        // want different answers: a font this reader cannot follow, against an invoice with no
        // total printed on it.
        `${read.unmapped ? `, ${read.unmapped} glyphs unmapped` : ""}`,
      `pdf ${figureLine(read.text)}`,
      ...scores(read.text),
      pdfPick
        ? `pdf picked ${pdfPick.currency} ${decimal(pdfPick.cents)} by ${decimalScore(
            pdfPick.margin,
          )} over ${pdfPick.candidates} candidates`
        : "pdf: no pick",
      // The page as the classifier reads it. Draw order is the producer's, not the reader's, so a
      // label can land after the figure it labels and the score is unarguable without seeing it.
      `pdf text: ${JSON.stringify(read.text.slice(0, PDF_TEXT_MAX))}`,
    )
  }

  const hints = payoutInBody(text)
  out.push(
    hints
      ? `payout: ${hints.iban ? hints.iban.value : ""}${
          hints.ukAccount ? `${hints.ukAccount.sortCode} ${hints.ukAccount.accountNumber}` : ""
        }`
      : "no destination in the text",
  )
  return out
}
