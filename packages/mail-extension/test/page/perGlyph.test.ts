/**
 * A page positioned one glyph at a time, through the whole page pipeline: the PDF's objects, its
 * font table, the scan, the leaves and their candidate sweep. The reader with its own pen and the
 * circuit's mirror must both read the figure the page draws, and part the words either side of it.
 */

import { describe, expect, it } from "vitest"

import { expandObjectStreams, parsePdfObjects } from "../../src/invoice/pdfObjects"
import { readPdfText } from "../../src/invoice/pdfText"
import { scanPage } from "../../src/prove/page/figures"
import { buildFontTable } from "../../src/prove/page/font"
import { pageContentBytes, pdfPages } from "../../src/prove/page/pdf"
import { planPageLeaves } from "../../src/prove/page/witness"
import { CAND_CHAIN_SEED } from "../../src/prove/tree/constants"
import { classicPdf, contentStream } from "../objects/fixtures"

const escape = (s: string): string =>
  s
    .replace(/[\\()]/g, (c) => `\\${c}`)
    .replace(/[\x80-\xff]/g, (c) => `\\${c.charCodeAt(0).toString(8)}`)

/** Helvetica's advances for what the fixture draws, in thousandths of an em. */
const ADVANCE: Record<string, number> = {
  " ": 278,
  ",": 278,
  ".": 278,
  "£": 556,
  "T": 611,
  "o": 556,
  "t": 278,
  "a": 556,
  "l": 222,
  "d": 556,
  "u": 556,
  "e": 556,
}
const advance = (ch: string): number => ADVANCE[ch] ?? (/\d/.test(ch) ? 556 : 500)

/**
 * One `Td` and one `Tj` per glyph, each move the previous glyph's advance at the font size, as a
 * producer that positions every glyph writes a line. A space is a move and no glyph.
 */
function perGlyphLine(text: string, size: number): string {
  const runs: string[] = []
  let dx = 0
  for (const ch of text) {
    if (ch !== " ") runs.push(`${(dx / 1000).toFixed(3)} 0 Td (${escape(ch)}) Tj`)
    dx = ch === " " ? dx + advance(ch) * size : advance(ch) * size
  }
  return runs.join(" ")
}

function perGlyphPdf(lines: readonly string[]): Uint8Array {
  const size = 10
  const content = [
    "BT",
    `/F1 ${size} Tf`,
    "1 0 0 1 40 700 Tm",
    ...lines.map((line, i) => `${i === 0 ? "" : "0 -14 Td "}${perGlyphLine(line, size)}`),
    "ET",
  ].join("\n")
  return classicPdf([
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    contentStream(content),
  ])
}

const cp1252 = new TextDecoder("windows-1252")

describe("a page positioned one glyph at a time", () => {
  const pdf = perGlyphPdf(["Total due \xa31,350.65", "Paid \xa30.00"])

  it("is read by the reader's pen and the circuit's mirror alike, figure whole", async () => {
    const document = parsePdfObjects(pdf)
    await expandObjectStreams(document)
    const [page] = pdfPages(document)
    const content = (await pageContentBytes(document, page!))!
    const table = await buildFontTable(document, page!)
    const scan = scanPage(content, table)
    const mine = cp1252.decode(scan.text)
    expect(mine).toContain("\xa31,350.65")
    expect(mine).toContain("\xa30.00")
    // The word gap before the figure and the line break after it both part it from its neighbours.
    expect(mine).toMatch(/ \xa31,350\.65 /)
    expect(scan.unmapped).toBe(0)

    const reference = (await readPdfText(pdf)).text
    expect(reference).toContain("\xa31,350.65")

    const leaves = planPageLeaves(scan, 0, CAND_CHAIN_SEED)
    const minors = leaves.flatMap((leaf) => leaf.candidates.map((c) => c.minor))
    expect(minors).toContain(135065n)
    expect(minors).toContain(0n)
  })

  it("keeps a word gap that is wider than the glyph before it", async () => {
    const document = parsePdfObjects(perGlyphPdf(["Total due"]))
    await expandObjectStreams(document)
    const [page] = pdfPages(document)
    const table = await buildFontTable(document, page!)
    const scan = scanPage((await pageContentBytes(document, page!))!, table)
    // The table reads every glyph at `DEFAULT_ADV`: the move after `e` (556 + 278) is a gap, the
    // narrow `t`'s own move (278) reads short enough to be one, and the word gap after the narrow
    // `l` (222 + 278) reads as its width.
    expect(cp1252.decode(scan.text)).toBe("Tot aldue")
  })
})
