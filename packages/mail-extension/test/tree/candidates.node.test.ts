/**
 * The candidate list against the chain the leaf actually published.
 *
 * `invoice_escrow::finalize` replays the list and requires it to equal `cand_chain_out`, so the only
 * test that means anything is the circuit's own answer. The leaf is executed here — not proved; the
 * solver runs every constraint and the proof after it says nothing more about the records.
 *
 * A body the mirror reads differently produces a different chain and this fails, which is the whole
 * point: `sweep.ts` is a port of `sweep.nr`, and nothing but this holds it to that.
 */

import { existsSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { CIRCUITS_DIR } from "./nodePort"
import { executeLeaves } from "./execute"
import { bodyCandidates, candidateList, replay } from "../../src/prove/tree/candidates"
import { CAND_CHAIN_SEED, CHUNK_BYTES, MAX_CANDIDATES } from "../../src/prove/tree/constants"
import { planLeaves } from "../../src/prove/tree/plan"

/** One character per byte, the way a signed body is read. */
const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0))

const POUND = "\u00a3"

const INVOICE = [
  "Invoice INV-2026-0042",
  `Subtotal ${POUND}1,000.00`,
  `VAT ${POUND}240.00`,
  `<b>Total amount due ${POUND}1,240.00</b>`,
  "",
].join("\r\n")

/**
 * A body of two chunks, so the chain has a seam in it and the second leaf starts mid-chain.
 *
 * The filler names no currency figure and no payout label: `invoice_destination` reads "iban",
 * "account" and "sort" out of the same window, and sixteen of any of them is a chunk no leaf proves.
 */
function twoChunks(): Uint8Array {
  const filler = "Line item for services rendered during the period. ".repeat(200)
  return latin1(filler.slice(0, CHUNK_BYTES) + INVOICE)
}

const compiled = existsSync(`${CIRCUITS_DIR}invoiceTree/leaf_final/target/invoice_leaf_final.json`)

describe("the candidate mirror", () => {
  it("reads the figures a body prints", () => {
    const body = latin1(INVOICE)
    const records = bodyCandidates(body, planLeaves(body))
    expect(records.map((r) => r.minor)).toEqual([100000n, 24000n, 124000n])
    // GBP, from the symbol in front of each figure.
    expect(new Set(records.map((r) => r.currency))).toEqual(new Set([0x474250]))
    expect(records.map((r) => r.offset)).toEqual(
      records.map((r) => r.offset).slice().sort((a, b) => a - b),
    )
  })

  /**
   * The leaf takes the LONGEST label anywhere in its 140-byte window; the reference takes the one
   * ending NEAREST the figure. So the VAT line here carries the "subtotal" above it, not its own
   * "vat", and the two implementations disagree about a figure neither is wrong about locally.
   * Pinned because it is the gap, not because it is right.
   */
  it("weights a figure by the longest label in the window, not the nearest", () => {
    const body = latin1(INVOICE)
    const records = bodyCandidates(body, planLeaves(body))
    // subtotal (-2), subtotal again (-2), total amount due (+3), all biased by LABEL_BIAS.
    expect(records.map((r) => r.labelBiased)).toEqual([6, 6, 11])
    expect(records.map((r) => r.emph)).toEqual([false, false, true])
  })

  it("refuses a list whose offsets do not increase", () => {
    const body = latin1(INVOICE)
    const [first] = bodyCandidates(body, planLeaves(body))
    expect(() => replay(CAND_CHAIN_SEED, [first!, first!])).toThrow(/not increasing/)
  })
})

describe.runIf(compiled)("against the compiled leaves", () => {
  it(
    "opens the chain a one-chunk body folded",
    async () => {
      const body = latin1(INVOICE)
      const { plan, claims } = await executeLeaves(body)
      const last = claims[claims.length - 1]!

      const list = candidateList(body, plan, last.candChainOut, last.candCount)
      expect(list.records).toHaveLength(3)
      expect(list.chain).toBe(BigInt(last.candChainOut))
      expect(list.fields).toHaveLength(MAX_CANDIDATES * 5)
      // The escrow reads `max_minor` off the fold and holds the list to it.
      expect(BigInt(last.maxMinor)).toBe(124000n)
    },
    300_000,
  )

  it(
    "opens the chain across a seam",
    async () => {
      const body = twoChunks()
      const { plan, claims } = await executeLeaves(body)
      expect(plan.chunks).toHaveLength(2)
      const last = claims[claims.length - 1]!
      const count = claims.reduce((n, claim) => n + claim.candCount, 0)

      const list = candidateList(body, plan, last.candChainOut, count)
      expect(list.records).toHaveLength(3)
      // Every figure is in the second chunk, so the first leaf passed the seed through untouched.
      expect(claims[0]!.candChainOut).toBe(claims[0]!.candChainIn)
    },
    600_000,
  )

  it(
    "reports a list that does not open the chain rather than shipping it",
    async () => {
      const body = latin1(INVOICE)
      const { plan, claims } = await executeLeaves(body)
      const last = claims[claims.length - 1]!
      expect(() => candidateList(body, plan, BigInt(last.candChainOut) + 1n, last.candCount)).toThrow(
        /does not open the leaves' chain/,
      )
    },
    300_000,
  )
})
