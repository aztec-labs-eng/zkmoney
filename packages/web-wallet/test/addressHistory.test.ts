/**
 * A "fresh" destination has no footprint anywhere: nothing on L1 (balance, sent transactions,
 * code) and nothing in this wallet (saved or withdrawn to). Either check alone is not enough.
 */
import { describe, expect, it, vi } from "vitest"
import { classifyAddressHistory, isKnownDestination } from "../src/features/withdraw/addressHistory"

vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => ({}) }))

const A = "0x1111111111111111111111111111111111111111"
const B = "0x2222222222222222222222222222222222222222"

describe("classifyAddressHistory", () => {
  it("is fresh only with no balance, no nonce and no code", () => {
    expect(classifyAddressHistory({ balance: 0n, nonce: 0, hasCode: false })).toBe("fresh")
  })

  it("is used with any of the three", () => {
    expect(classifyAddressHistory({ balance: 1n, nonce: 0, hasCode: false })).toBe("used")
    expect(classifyAddressHistory({ balance: 0n, nonce: 1, hasCode: false })).toBe("used")
    expect(classifyAddressHistory({ balance: 0n, nonce: 0, hasCode: true })).toBe("used")
  })
})

describe("isKnownDestination", () => {
  it("matches saved wallets and past withdrawals case-insensitively", () => {
    expect(isKnownDestination(A.toUpperCase().replace("0X", "0x"), [{ address: A }], [])).toBe(true)
    expect(isKnownDestination(B, [], [{ recipient: B.toUpperCase().replace("0X", "0x") }])).toBe(
      true,
    )
  })

  it("is false for an address this wallet never touched", () => {
    expect(isKnownDestination(B, [{ address: A }], [{ recipient: A }])).toBe(false)
  })
})
