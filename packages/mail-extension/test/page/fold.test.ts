/**
 * `invoice_page::join` on this side, over hand-built claims: what a run publishes, which seams it
 * refuses in the circuit's words, and how many levels bring a page set under the root budget.
 */

import { describe, expect, it } from "vitest"

import { zeroBackHalo, zeroFwdHalo } from "../../src/prove/page/commit"
import { CONTENT_SEED, MAX_FONTS } from "../../src/prove/page/constants"
import { SCAN_START } from "../../src/prove/page/figures"
import {
  claimInputs,
  foldClaims,
  foldFailure,
  levelsToFit,
  rootsAfter,
} from "../../src/prove/page/fold"
import { joinFailure, type PageLeafClaim } from "../../src/prove/page/witness"

const FONTS = 55n

/** Leaf `i` of a page, cut at 372-byte windows, chained on every seam to `i - 1`. */
function leaf(i: number, last: boolean): PageLeafClaim {
  return {
    pageIndex: 0,
    leafIndex: i,
    windowOffset: i * 372,
    windowLen: 372,
    contentStateIn: i === 0 ? CONTENT_SEED : 1000n + BigInt(i),
    contentStateOut: 1001n + BigInt(i),
    fontsCommit: FONTS,
    fontIn: i === 0 ? MAX_FONTS : 3,
    fontOut: 3,
    unmapped: 0,
    candChainIn: 500n + BigInt(i),
    candChainOut: 501n + BigInt(i),
    candCount: 1,
    maxMinor: BigInt(10_000 * (i + 1)),
    dest: [0n, 0n, 0n, 0n, 0n, 0n],
    textOffsetIn: i * 40,
    textOffsetOut: (i + 1) * 40,
    last,
    haloBack: i === 0 ? 0 : 9,
    haloFwd: last ? [0, 0] : [7, 8],
    ownHead: [7, 8],
    ownTail: 9,
    textHeadCommit: 200n + BigInt(i),
    textFwdHaloCommit: last ? zeroFwdHalo() : 201n + BigInt(i),
    textTailCommit: 300n + BigInt(i),
    textBackHaloCommit: i === 0 ? zeroBackHalo() : 299n + BigInt(i),
    stateIn: { ...SCAN_START, mode: i === 0 ? SCAN_START.mode : 3 },
    stateOut: { ...SCAN_START, mode: last ? SCAN_START.mode : 3 },
    pageVkHash: 77n,
    nodeVkHash: 78n,
    senderCommit: 0n,
    currencyMask: 0,
  }
}

describe("foldClaims", () => {
  it("unions the currency masks, as `invoice_page::join` does", () => {
    const run = foldClaims(
      { ...leaf(0, false), currencyMask: 4 },
      { ...leaf(1, true), currencyMask: 1 },
    )
    expect(run.currencyMask).toBe(5)
  })

  it("carries the first run's sender, as `invoice_page::join` does", () => {
    expect(foldClaims(leaf(0, false), { ...leaf(1, true), senderCommit: 9n }).senderCommit).toBe(9n)
    expect(
      foldClaims({ ...leaf(0, false), senderCommit: 7n }, { ...leaf(1, true), senderCommit: 9n })
        .senderCommit,
    ).toBe(7n)
  })

  it("enters as the first leaf and leaves as the last", () => {
    const run = foldClaims(leaf(0, false), leaf(1, true))
    expect(run).toMatchObject({
      leafIndex: 0,
      windowOffset: 0,
      windowLen: 744,
      contentStateIn: CONTENT_SEED,
      contentStateOut: 1002n,
      fontIn: MAX_FONTS,
      candChainIn: 500n,
      candChainOut: 502n,
      candCount: 2,
      maxMinor: 20_000n,
      textOffsetOut: 80,
      last: true,
      haloBack: 0,
      haloFwd: [0, 0],
      textBackHaloCommit: zeroBackHalo(),
      textFwdHaloCommit: zeroFwdHalo(),
    })
    // A run reads as a page's first and last leaf under the escrow's rules.
    expect(joinFailure(null, run)).toBeNull()
  })

  it("folds again and seams to a leaf, with the leaf index rising rather than stepping", () => {
    const run = foldClaims(foldClaims(leaf(0, false), leaf(1, false)), leaf(2, false))
    expect(run.windowLen).toBe(1116)
    expect(run.candCount).toBe(3)
    expect(joinFailure(run, leaf(3, true))).toBeNull()
    expect(foldClaims(run, leaf(3, true)).last).toBe(true)
  })

  it("merges the destination the way the escrow merges it", () => {
    const left = { ...leaf(0, false), dest: [11n, 0n, 0n, 0n, 0n, 0n] }
    const agreeing = { ...leaf(1, true), dest: [11n, 0n, 22n, 0n, 0n, 0n] }
    expect(foldClaims(left, agreeing).dest).toEqual([11n, 0n, 22n, 0n, 0n, 0n])
    const differing = { ...leaf(1, true), dest: [12n, 0n, 0n, 0n, 0n, 0n] }
    expect(foldClaims(left, differing).dest).toEqual([11n, 1n, 0n, 0n, 0n, 0n])
  })

  it("refuses what the node refuses, in its words", () => {
    expect(foldFailure(leaf(0, false), { ...leaf(1, true), windowOffset: 400 })).toBe(
      "page windows are not adjacent",
    )
    expect(foldFailure(leaf(0, false), { ...leaf(1, true), contentStateIn: 4242n })).toBe(
      "content sponge does not chain",
    )
    expect(foldFailure({ ...leaf(0, false), leafIndex: 2 }, leaf(1, true))).toBe(
      "page leaves are not in order",
    )
    expect(foldFailure(leaf(0, true), leaf(1, true))).toBe("a page continues past its last leaf")
    expect(foldFailure(leaf(0, false), { ...leaf(1, true), nodeVkHash: 1n })).toBe(
      "page node key does not chain",
    )
    expect(foldFailure(leaf(0, false), { ...leaf(1, true), windowLen: 0 })).toBe(
      "page leaf owns no byte",
    )
    expect(() => foldClaims(leaf(0, false), { ...leaf(1, true), textHeadCommit: 1n })).toThrow(
      "text forward halo is not the next head",
    )
  })

  it("encodes a claim as the node's ABI takes it", () => {
    const inputs = claimInputs(leaf(1, true)) as Record<string, unknown>
    expect(inputs.leaf_index).toBe(1)
    expect(inputs.last).toBe(true)
    expect(inputs.halo_fwd).toEqual([0, 0])
    expect(inputs.dest).toEqual({
      iban: `0x${"0".repeat(64)}`,
      iban_split: false,
      sort: `0x${"0".repeat(64)}`,
      sort_split: false,
      account: `0x${"0".repeat(64)}`,
      account_split: false,
    })
    expect((inputs.state_in as Record<string, unknown>).mode).toBe(3)
    expect(inputs.node_vk_hash).toBe(`0x${"0".repeat(62)}4e`)
  })
})

describe("levelsToFit", () => {
  it("folds each page until the roots fit, and names a page set that cannot", () => {
    expect(rootsAfter([5, 4], 0)).toBe(9)
    expect(rootsAfter([5, 4], 1)).toBe(5)
    expect(rootsAfter([5, 4], 2)).toBe(3)
    expect(levelsToFit([5, 4], 4)).toBe(2)
    expect(levelsToFit([5, 4], 9)).toBe(0)
    expect(levelsToFit([23], 4)).toBe(3)
    expect(levelsToFit([50], 1)).toBe(6)
    expect(levelsToFit([13], 2)).toBe(3)
    expect(levelsToFit([1, 1, 1, 1, 1], 4)).toBeNull()
  })
})
