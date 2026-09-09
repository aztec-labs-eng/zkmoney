/**
 * The payable total of a signed message, from the text parts first and an attached PDF second.
 *
 * Text first because that is where the referent is: the signed bytes decode to it under tables
 * fixed by standards, so the figure is a function of what the sender signed. A PDF's
 * glyph-to-character mapping is data the producer chose, so a figure read off a page says what the
 * document claims it prints. Weaker, and the only figure an invoice carrying its total on the
 * document alone ever offers.
 */

import { classify, textParts, type Pick } from "@obsidion/mail-core"
import { binaryToBytes } from "./bytes"
import { htmlToText } from "./extract"
import { leafParts, parseMessage } from "./mime"
import { readPdfText } from "./pdfText"

export interface Total extends Pick {
  /** Which artifact the figure came from. A PDF total is worth saying out loud. */
  source: "text" | "pdf"
}

export async function totalOf(headers: string, signedBody: string): Promise<Total | null> {
  const text = textParts({ headers, body: signedBody })
    .parts.map(htmlToText)
    .join("\n")
  const fromText = classify(text)
  if (fromText) return { ...fromText, source: "text" }

  for (const pdf of pdfParts(headers, signedBody)) {
    const pick = classify(await readPdfText(pdf))
    if (pick) return { ...pick, source: "pdf" }
  }
  return null
}

/** PDF attachments of the signed body, transfer-decoded. */
export function pdfParts(headers: string, signedBody: string): Uint8Array[] {
  const parsed = parseMessage(binaryToBytes(`${headers}\r\n\r\n${signedBody}`))
  return leafParts(parsed)
    .filter((part) => part.mediaType === "application/pdf")
    .map((part) => part.body)
}
