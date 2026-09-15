/** The figures a closed proof settles are the escrow's, and a list the escrow refuses is refused. */

import { describe, expect, it } from "vitest"

import { bodyCandidates, bodySweep, flattenCandidates, replay } from "../prove/tree/candidates"
import { fromPublicInputs, type RangeClaim } from "../prove/tree/claim"
import { CAND_CHAIN_SEED, CLAIM_FIELDS } from "../prove/tree/constants"
import { toField } from "../prove/tree/field"
import { planLeaves } from "../prove/tree/plan"
import type { StoredProof } from "../prove/queue/store"
import { provedFigures } from "./proved"

const bytes = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff)

const BODY = bytes(
  [
    "Nordwind GmbH",
    "Consulting services     85.67 EUR",
    "VAT 19%                 16.28 EUR",
    "Total due              101.95 EUR",
    "",
  ].join("\r\n"),
)

const IBAN_HASH = 0xabcn

/** A whole-body claim over `body`, as the leaves would fold to, with the account slot filled. */
function bodyClaim(body: Uint8Array, over: Partial<RangeClaim> = {}): RangeClaim {
  const { records, currencyMask } = bodySweep(body, planLeaves(body))
  const largest = records.reduce((a, r) => (r.minor > a ? r.minor : a), 0n)
  const claim = fromPublicInputs(Array(CLAIM_FIELDS).fill("0x0"))
  return {
    ...claim,
    candChainOut: toField(replay(CAND_CHAIN_SEED, records)),
    candCount: records.length,
    maxMinor: toField(largest),
    currencyMask,
    dest: { ...claim.dest, iban: toField(IBAN_HASH) },
    ...over,
  }
}

const textProof = (claim: RangeClaim): StoredProof =>
  ({ id: "t", leaves: [{ claim, proofFields: [] }], attachment: null } as unknown as StoredProof)

describe("provedFigures over the signed text", () => {
  it("picks the escrow's total and account from the records that open the chain", async () => {
    const figures = await provedFigures(textProof(bodyClaim(BODY)), async () => BODY)
    expect(figures.source).toBe("body")
    expect(figures.amount).toMatchObject({
      state: "picked",
      minor: 10195n,
      currency: "EUR",
      value: "101.95",
    })
    expect(figures.destination).toEqual({ named: true, hash: IBAN_HASH, via: "IBAN" })
  })

  it("settles a bare total in the one currency the body names", async () => {
    const bare = bytes("Amounts in EUR\r\nConsulting 85.67\r\nVAT 16.28\r\nTotal due 101.95\r\n")
    const figures = await provedFigures(textProof(bodyClaim(bare)), async () => bare)
    expect(figures.amount).toMatchObject({ state: "picked", minor: 10195n, currency: "EUR" })
  })

  it("refuses a bare total where the body names two currencies", async () => {
    const two = bytes(
      "Amounts in EUR or USD\r\nConsulting 85.67\r\nVAT 16.28\r\nTotal due 101.95\r\n",
    )
    const figures = await provedFigures(textProof(bodyClaim(two)), async () => two)
    expect(figures.amount).toMatchObject({
      state: "refused",
      refusal: "bare figure under no single document currency",
    })
  })

  it("refuses a body whose records do not open the leaves' chain", async () => {
    const other = bytes("Total due 999.00 EUR\r\n")
    const figures = await provedFigures(textProof(bodyClaim(BODY)), async () => other)
    expect(figures.amount).toMatchObject({ state: "refused" })
    expect((figures.amount as { refusal: string }).refusal).toMatch(/counted|chain/)
  })

  it("reports a body with no currency figure", async () => {
    const empty = bytes("Thanks for your order.\r\n")
    const figures = await provedFigures(textProof(bodyClaim(empty)), async () => empty)
    expect(figures.amount).toEqual({ state: "none" })
  })

  it("reports a total the scorer cannot separate from a rival", async () => {
    // Two repeats against the largest figure: 320 to 280, under the escrow's margin.
    const tied = bytes("Item 50.00 EUR\r\nItem 50.00 EUR\r\nOther 70.00 EUR\r\n")
    const figures = await provedFigures(textProof(bodyClaim(tied)), async () => tied)
    expect(figures.amount).toMatchObject({ state: "ambiguous" })
  })

  it("names no account when the leaves answered a label twice", async () => {
    const claim = bodyClaim(BODY)
    const split = { ...claim, dest: { ...claim.dest, ibanSplit: true } }
    const figures = await provedFigures(textProof(split), async () => BODY)
    expect(figures.destination.named).toBe(false)
  })
})

describe("provedFigures over a PDF", () => {
  const page = bytes("Total due 101.95 EUR\r\nIBAN DE89 3704 0044 0532 0130 00\r\n")
  const records = bodyCandidates(page, planLeaves(page))
  const chainOut = replay(CAND_CHAIN_SEED, records)
  // Stored the way `jsonSafe` writes a claim: every field element a hex string.
  const roots = [
    {
      claim: {
        candChainIn: toField(CAND_CHAIN_SEED),
        candChainOut: toField(chainOut),
        candCount: 1,
      },
    },
  ]
  const proof = (candidates: string[] | undefined): StoredProof =>
    ({
      id: "p",
      format: "pdf-bound-v2",
      leaves: [{ claim: bodyClaim(bytes("\r\n"), { candCount: 0 }), proofFields: [] }],
      attachment: {
        pages: {
          proved: true,
          proof: {
            roots,
            figures: 1,
            largest: "10195",
            dest: { ...fromPublicInputs(Array(CLAIM_FIELDS).fill("0x0")).dest, iban: toField(7n) },
            senderCommit: toField(9n),
          },
        },
      },
      ...(candidates ? { attachmentCandidates: candidates } : {}),
    } as unknown as StoredProof)

  it("reads the total and the account from the pages, never the body", async () => {
    const figures = await provedFigures(proof(flattenCandidates(records)), async () => {
      throw new Error("the body is not read for a PDF")
    })
    expect(figures.source).toBe("pdf")
    expect(figures.amount).toMatchObject({ state: "picked", minor: 10195n, currency: "EUR" })
    expect(figures.destination).toEqual({ named: true, hash: 7n, via: "IBAN" })
    expect(figures.senderCommits).toEqual([0n, 9n])
  })

  it("refuses records that do not open the page's chain", async () => {
    const forged = flattenCandidates([{ ...records[0]!, minor: 99999n }])
    const figures = await provedFigures(proof(forged), async () => page)
    expect(figures.amount).toMatchObject({ state: "refused" })
  })

  it("asks for a fresh proof when the saved one carries no records", async () => {
    const figures = await provedFigures(proof(undefined), async () => page)
    expect(figures.amount).toMatchObject({ state: "refused", refusal: /prove it again/ })
  })
})
