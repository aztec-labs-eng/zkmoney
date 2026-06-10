/**
 * Unit tests for rendezvous (HRW) ranking.
 */

import { describe, it, expect } from "vitest"
import { rendezvousScore, rankOf } from "../../src/sweeper/rendezvous.js"
import type { Address } from "viem"

const A = ("0x" + "aa".repeat(20)) as Address
const B = ("0x" + "bb".repeat(20)) as Address
const C = ("0x" + "cc".repeat(20)) as Address
const DEP = ("0x" + "11".repeat(20)) as Address
const DEP2 = ("0x" + "22".repeat(20)) as Address

describe("rendezvousScore", () => {
  it("is deterministic", () => {
    expect(rendezvousScore(A, DEP)).toBe(rendezvousScore(A, DEP))
  })

  it("differs by member and by deposit", () => {
    expect(rendezvousScore(A, DEP)).not.toBe(rendezvousScore(B, DEP))
    expect(rendezvousScore(A, DEP)).not.toBe(rendezvousScore(A, DEP2))
  })
})

describe("rankOf", () => {
  it("ranks 0 for a single-member set", () => {
    expect(rankOf(A, [A], DEP)).toBe(0)
  })

  it("ranks 0 for an empty-ish set (no peers)", () => {
    expect(rankOf(A, [], DEP)).toBe(0)
  })

  it("returns lowest priority (length) when self is not in the set", () => {
    expect(rankOf(A, [B, C], DEP)).toBe(2)
  })

  it("is case-insensitive on self", () => {
    const rLower = rankOf(A.toLowerCase() as Address, [A, B], DEP)
    const rUpper = rankOf(A.toUpperCase().replace("0X", "0x") as Address, [A, B], DEP)
    expect(rLower).toBe(rUpper)
  })

  it("assigns exactly one primary and a full 0..N-1 permutation", () => {
    const set = [A, B, C]
    const ranks = set.map((m) => rankOf(m, set, DEP))
    expect(ranks.filter((r) => r === 0)).toHaveLength(1)
    expect([...ranks].sort()).toEqual([0, 1, 2])
  })

  it("can reassign the primary for a different deposit", () => {
    const set = [A, B, C]
    const primaryFor = (d: Address) => set.find((m) => rankOf(m, set, d) === 0)
    // Not asserting which — just that the function is well-defined per deposit.
    expect(primaryFor(DEP)).toBeDefined()
    expect(primaryFor(DEP2)).toBeDefined()
  })
})
