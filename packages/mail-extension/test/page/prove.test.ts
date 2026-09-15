/**
 * The page leaf, proved for real over a real invoice.
 *
 * Harbour Freight's invoice is in the local corpus, gitignored and never copied anywhere tracked; a checkout
 * without it skips. Every leaf of both pages is first executed, so a mirror that disagrees with the
 * circuit is named field by field in seconds, and only then proved: the first leaf of page 1, then
 * the rest of page 1, then page 2. The seams are checked as `join_attachment` checks them, and the
 * last leaf's content state against one absorb over the whole plaintext.
 *
 *   PROVE=1 npx vitest run --testTimeout=3600000 test/page/prove
 */

import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  expandObjectStreams,
  parsePdfObjects,
  type PdfDocument,
  type PdfValue,
} from "../../src/invoice/pdfObjects"
import { contentCommit } from "../../src/prove/page/commit"
import { PAGE_LEAF_FIELDS } from "../../src/prove/page/constants"
import { scanPage } from "../../src/prove/page/figures"
import { buildFontTable, type FontTable } from "../../src/prove/page/font"
import { pageContentBytes, pdfPages } from "../../src/prove/page/pdf"
import {
  expectedClaim,
  joinFailure,
  type PageLeafClaim,
  pageLeafInputs,
  type PageLeafWitness,
  planPageLeaves,
} from "../../src/prove/page/witness"
import { CAND_CHAIN_SEED } from "../../src/prove/tree/constants"
import { createPagePort, type PagePort, type ProvedPageLeaf, readPageArtifact } from "./pagePort"

const MINUTES = 60_000

/** The leaf carries whatever pair it is handed; here nothing verifies a root, so zeros. */
const KEYS = { pageVkHash: 0n, nodeVkHash: 0n }

const HARBOUR_FREIGHT = fileURLToPath(
  new URL("../corpus/invoices/supplier-invoice.pdf", import.meta.url),
)

const artifact = process.env.PROVE ? readPageArtifact() : null
const ready = artifact !== null && existsSync(HARBOUR_FREIGHT)

interface PlannedPage {
  index: number
  content: Uint8Array
  table: FontTable
  leaves: PageLeafWitness[]
}

async function planPages(document: PdfDocument, pages: PdfValue[]): Promise<PlannedPage[]> {
  const out: PlannedPage[] = []
  let chain = CAND_CHAIN_SEED
  for (const [index, page] of pages.entries()) {
    const content = await pageContentBytes(document, page)
    if (content === null) throw new Error(`page ${index} has no content`)
    const table = await buildFontTable(document, page)
    const leaves = planPageLeaves(scanPage(content, table), index, chain)
    chain = leaves[leaves.length - 1]!.candChainOut
    out.push({ index, content, table, leaves })
  }
  return out
}

/** Every field of the mirror's claim against the circuit's, named on a mismatch. */
function expectClaim(actual: PageLeafClaim, leaf: PageLeafWitness, table: FontTable): void {
  const { dest: _dest, ...comparable } = actual
  expect(comparable).toEqual(expectedClaim(leaf, table, KEYS))
}

function expectChain(claims: PageLeafClaim[]): void {
  claims.forEach((claim, i) => {
    expect(joinFailure(i === 0 ? null : claims[i - 1]!, claim), `leaf ${i}`).toBeNull()
  })
  expect(claims[claims.length - 1]!.last).toBe(true)
}

describe.skipIf(!ready)("page leaves over Harbour Freight's invoice", () => {
  let pages: PlannedPage[] = []
  let port: PagePort
  const proved = new Map<string, ProvedPageLeaf>()

  beforeAll(async () => {
    const document = parsePdfObjects(new Uint8Array(readFileSync(HARBOUR_FREIGHT)))
    await expandObjectStreams(document)
    pages = await planPages(document, pdfPages(document))
    port = await createPagePort(artifact!, (m) => console.log(m))
  }, 10 * MINUTES)

  afterAll(async () => {
    await port?.dispose()
  })

  it("cuts both pages into the leaves the circuit expects", () => {
    expect(pages).toHaveLength(2)
    expect(pages.map((p) => p.leaves.length)).toEqual([5, 4])
    // Two WinAnsi Type1 fonts and no resolved rows: the table is the names alone.
    expect(pages[0]!.table.fonts).toHaveLength(2)
    expect(pages[0]!.table.rows).toHaveLength(0)
    for (const page of pages) {
      expect(page.leaves.reduce((sum, leaf) => sum + leaf.scan.unmapped, 0)).toBe(0)
    }
  })

  it(
    "executes every leaf of both pages, and each claim is the mirror's",
    async () => {
      for (const page of pages) {
        const claims: PageLeafClaim[] = []
        for (const leaf of page.leaves) {
          const { claim, ms } = await port.execute(pageLeafInputs(leaf, page.table, KEYS))
          console.log(
            `page ${page.index} leaf ${leaf.scan.index}: execute ${ms}ms, ` +
              `${leaf.candidates.length} figures, text ${leaf.scan.text.length}`,
          )
          expectClaim(claim, leaf, page.table)
          claims.push(claim)
        }
        expectChain(claims)
        expect(claims[claims.length - 1]!.contentStateOut).toBe(contentCommit(page.content))
        // Whatever the page names is named once: no label answered twice.
        for (const claim of claims) {
          expect(claim.dest[1]).toBe(0n)
          expect(claim.dest[3]).toBe(0n)
          expect(claim.dest[5]).toBe(0n)
        }
      }
      // The invoice's total, drawn on page 1, is among the figures the leaves absorbed.
      const minors = pages[0]!.leaves.flatMap((leaf) => leaf.candidates.map((c) => c.minor))
      expect(minors).toContain(76080n)
    },
    30 * MINUTES,
  )

  it(
    "proves the first leaf of page 1",
    async () => {
      const page = pages[0]!
      const leaf = page.leaves[0]!
      const result = await port.prove(pageLeafInputs(leaf, page.table, KEYS))
      proved.set("0/0", result)
      expect(result.verified).toBe(true)
      expectClaim(result.claim, leaf, page.table)
      expect(result.publicInputs).toHaveLength(PAGE_LEAF_FIELDS)
      console.log(
        `page 0 leaf 0: proof ${result.proofFields.length} fields, ` +
          `execute ${result.executeMs}ms prove ${result.proveMs}ms verify ${result.verifyMs}ms`,
      )
    },
    60 * MINUTES,
  )

  for (const pageIndex of [0, 1]) {
    it(
      `proves every leaf of page ${pageIndex + 1}, and they join`,
      async () => {
        const page = pages[pageIndex]!
        const claims: PageLeafClaim[] = []
        for (const leaf of page.leaves) {
          const key = `${pageIndex}/${leaf.scan.index}`
          let result = proved.get(key)
          if (!result) {
            result = await port.prove(pageLeafInputs(leaf, page.table, KEYS))
            proved.set(key, result)
          }
          expect(result.verified, key).toBe(true)
          expectClaim(result.claim, leaf, page.table)
          claims.push(result.claim)
          console.log(
            `page ${pageIndex} leaf ${leaf.scan.index}: execute ${result.executeMs}ms ` +
              `prove ${result.proveMs}ms verify ${result.verifyMs}ms`,
          )
        }
        expectChain(claims)
        expect(claims[claims.length - 1]!.contentStateOut).toBe(contentCommit(page.content))
      },
      120 * MINUTES,
    )
  }
})
