import { describe, expect, it } from "vitest"

import {
  flattenCandidates,
  pageCandidateList,
  replay,
  unflattenCandidates,
  type CandidateRecord,
} from "./candidates"
import { CAND_CHAIN_SEED } from "./constants"
import { LABEL_BIAS } from "./sweep"

const record = (
  offset: number,
  minor: number,
  over: Partial<CandidateRecord> = {},
): CandidateRecord => ({
  offset,
  minor: BigInt(minor),
  currency: 0x455552,
  labelBiased: LABEL_BIAS,
  emph: false,
  ...over,
})

describe("the flat list", () => {
  it("reads back what it wrote", () => {
    const records = [record(3, 8567), record(40, 1628, { labelBiased: 11, emph: true })]
    expect(unflattenCandidates(flattenCandidates(records), 2)).toEqual(records)
  })

  it("refuses a list that is not the escrow's width", () => {
    expect(() => unflattenCandidates(["0x0"], 0)).toThrow("not the escrow's width")
  })
})

describe("pageCandidateList", () => {
  const first = [record(0, 8567), record(30, 10195)]
  const second = [record(5, 10195)]
  const firstOut = replay(CAND_CHAIN_SEED, first)
  const pages = [
    { candChainIn: CAND_CHAIN_SEED, candChainOut: firstOut, candCount: 2 },
    { candChainIn: firstOut, candChainOut: replay(firstOut, second), candCount: 1 },
  ]

  it("opens each page's chain in document order, offsets restarting per page", () => {
    const flat = flattenCandidates([...first, ...second])
    expect(pageCandidateList(pages, flat)).toEqual([...first, ...second])
  })

  it("refuses a record moved between pages", () => {
    const flat = flattenCandidates([first[0]!, second[0]!, first[1]!])
    expect(() => pageCandidateList(pages, flat)).toThrow("does not open the PDF page's chain")
  })

  it("refuses pages whose chains do not join", () => {
    const flat = flattenCandidates([...first, ...second])
    const broken = [pages[0]!, { ...pages[1]!, candChainIn: 1n }]
    expect(() => pageCandidateList(broken, flat)).toThrow("chain does not join")
  })
})
