/**
 * The figures scan against the reader, over every corpus PDF.
 *
 * `readPdfText` reads a page with a pen; `scanPage` reads it without one, the way the circuit does.
 * The two agree wherever a word gap is a move or a wide kern, and differ where the pen matters,
 * which `figures.nr` names: a producer drawing one glyph per operator. This runs both over the
 * corpus and reports, per document, whether the glyphs, the candidate set and the payout
 * destination agree, and whether the page fits the leaf's bounds at all. The corpus is other
 * people's invoices, gitignored; a checkout without one skips, and nothing here prints a value out
 * of a document, only which documents differ and why.
 *
 * Three readings the reference makes and the circuit does not, kept apart so the pen's share is
 * visible: text is Windows-1252, so the reference's glyphs are projected the way `font.ts` projects
 * a CMap destination before they are compared; a composite font drawn as a literal `(\0A\0r)` is
 * two-byte codes to the circuit and text to the reader, so those documents are counted apart; and
 * `payoutInBody` anchors a table label to the head of a line, where
 * `invoice_destination::could_label` anchors it to a non-letter, so the pen-less text is read with
 * a break before each label start.
 *
 *   npx vitest run test/page/corpus
 */

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { candidates, payoutInBody } from "@obsidion/mail-core"

import { expandObjectStreams, parsePdfObjects } from "../../src/invoice/pdfObjects"
import { readPdfText } from "../../src/invoice/pdfText"
import { scanPage } from "../../src/prove/page/figures"
import { assertTableFits, buildFontTable, projectDestination } from "../../src/prove/page/font"
import { pageContentBytes, pdfPages } from "../../src/prove/page/pdf"
import { PageRefused } from "../../src/prove/page/refused"
import { planPageLeaves } from "../../src/prove/page/witness"
import { CAND_CHAIN_SEED } from "../../src/prove/tree/constants"

const DIRS = ["invoices", "web"].map((d) =>
  fileURLToPath(new URL(`../corpus/${d}/`, import.meta.url)),
)

const files = DIRS.flatMap((dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".pdf"))
        .map((f) => dir + f)
    : [],
)

const cp1252 = new TextDecoder("windows-1252")

interface Row {
  file: string
  pages: number
  leaves: number
  unmapped: number
  /** A content stream carries a raw NUL byte: a composite font drawn as a literal string. */
  nul: boolean
  glyphs: boolean
  figures: boolean
  destination: boolean
  /** Null where every page fits the leaf's bounds, else the first refusal. */
  refused: string | null
  error: string | null
}

/** The reference's glyphs as the circuit would draw them: Windows-1252, whitespace aside. */
function projected(text: string): string {
  let out = ""
  for (const ch of text) {
    if (/\s/.test(ch)) continue
    const bytes = projectDestination(ch)
    if (bytes !== null && bytes.length > 0) out += cp1252.decode(Uint8Array.from(bytes))
  }
  return out
}

const figureSet = (s: string): string =>
  candidates(s)
    .map((c) => `${c.currency}:${c.cents}`)
    .sort()
    .join(" ")

const destination = (s: string): string => {
  const found = payoutInBody(s)
  return JSON.stringify({ iban: found?.iban ?? null, uk: found?.ukAccount ?? null })
}

/** A line break before every label start `could_label` admits: a label never continues a word. */
const lined = (s: string): string => s.replace(/(?<![A-Za-z])(?=iba|acc|a\/c|sor)/gi, "\n")

async function measure(path: string): Promise<Row> {
  const file = path.split("/").slice(-2).join("/")
  const pdf = new Uint8Array(readFileSync(path))
  const reference = await readPdfText(pdf)
  const row: Row = {
    file,
    pages: 0,
    leaves: 0,
    unmapped: 0,
    nul: false,
    glyphs: false,
    figures: false,
    destination: false,
    refused: null,
    error: null,
  }
  try {
    const document = parsePdfObjects(pdf)
    await expandObjectStreams(document)
    const texts: string[] = []
    let chain = CAND_CHAIN_SEED
    for (const [index, page] of pdfPages(document).entries()) {
      const content = await pageContentBytes(document, page)
      if (content === null) continue
      row.nul = row.nul || content.includes(0)
      const table = await buildFontTable(document, page)
      const scan = scanPage(content, table)
      row.pages += 1
      row.leaves += scan.leaves.length
      row.unmapped += scan.unmapped
      texts.push(cp1252.decode(scan.text))
      if (row.refused === null) {
        try {
          assertTableFits(table)
          const leaves = planPageLeaves(scan, index, chain)
          chain = leaves[leaves.length - 1]!.candChainOut
        } catch (e) {
          row.refused = e instanceof Error ? e.message : String(e)
        }
      }
    }
    const mine = texts.join("\n")
    row.glyphs = mine.replace(/\s+/g, "") === projected(reference.text)
    row.figures = figureSet(mine) === figureSet(reference.text)
    row.destination = destination(lined(mine)) === destination(reference.text)
  } catch (e) {
    if (e instanceof PageRefused) row.refused = e.message
    else row.error = String(e)
  }
  return row
}

function report(rows: Row[]): string {
  const n = rows.length
  const count = (f: (r: Row) => boolean) => rows.filter(f).length
  const flags = (r: Row) =>
    [r.nul ? "nul" : "", r.unmapped > 0 ? "unmapped" : "", r.refused ? "refused" : ""]
      .filter(Boolean)
      .join(" ")
  const list = (f: (r: Row) => boolean) =>
    rows.filter(f).map((r) => `  ${r.file}  ${flags(r)}`.trimEnd())
  const clean = (r: Row) => !r.nul && r.error === null
  return [
    `${n} documents, ${rows.reduce((s, r) => s + r.pages, 0)} pages, ${rows.reduce(
      (s, r) => s + r.leaves,
      0,
    )} leaves`,
    `glyphs agree       ${count((r) => r.glyphs)}/${n}`,
    `candidate sets     ${count((r) => r.figures)}/${n}`,
    `destinations       ${count((r) => r.destination)}/${n}`,
    `NUL in a literal   ${count((r) => r.nul)}/${n}  (composite fonts drawn as literals)`,
    `  of the rest: glyphs ${count((r) => clean(r) && r.glyphs)}, candidates ${count(
      (r) => clean(r) && r.figures,
    )}, destinations ${count((r) => clean(r) && r.destination)} of ${count(clean)}`,
    `no unmapped glyph  ${count((r) => r.error === null && r.unmapped === 0)}/${n}`,
    `fits every bound   ${count((r) => r.error === null && r.refused === null)}/${n}`,
    `scan errors        ${count((r) => r.error !== null)}/${n}`,
    "",
    "candidate sets differ, no NUL:",
    ...list((r) => !r.figures && !r.nul),
    "destinations differ, no NUL:",
    ...list((r) => !r.destination && !r.nul),
    "refused by a leaf bound:",
    ...rows.filter((r) => r.refused !== null).map((r) => `  ${r.file}: ${r.refused}`),
    "scan errors:",
    ...rows.filter((r) => r.error !== null).map((r) => `  ${r.file}: ${r.error}`),
  ].join("\n")
}

describe.skipIf(files.length === 0)("the figures scan over the corpus", () => {
  it("agrees with the reader wherever the pen does not decide", async () => {
    const rows: Row[] = []
    for (const path of files) rows.push(await measure(path))
    console.log(`\n${report(rows)}\n`)

    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((r) => r.error !== null)).toEqual([])
    // Harbour Freight is the page the proving test walks: every reading has to agree on it.
    const harbourFreight = rows.find((r) => r.file.includes("supplier-invoice"))
    if (harbourFreight) {
      expect(harbourFreight.glyphs).toBe(true)
      expect(harbourFreight.figures).toBe(true)
      expect(harbourFreight.destination).toBe(true)
      expect(harbourFreight.refused).toBeNull()
      expect(harbourFreight.unmapped).toBe(0)
      expect(harbourFreight.nul).toBe(false)
    }
  }, 600_000)
})
