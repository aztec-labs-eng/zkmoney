import { describe, expect, it } from "vitest"
import { depositSender } from "../../../src/engine/deposits/depositFunding"

const RELAYER = `0x${"5e".repeat(20)}`
const SENDER = `0x${"6a".repeat(20)}`
const DEPOSITOR = `0x${"7b".repeat(20)}`
const BASE = 8453

describe("depositSender", () => {
  it("names the bridge-in's depositor on the chain it left, never the relayer that filled it", () => {
    const filled = { funding: "bridge", fundingFromAddress: RELAYER } as const
    expect(depositSender(filled, { depositor: DEPOSITOR, originChainId: BASE }, true)).toEqual({
      address: DEPOSITOR,
      originChainId: BASE,
    })
    expect(depositSender(filled, undefined, true)).toBeUndefined()
  })

  it("names the sender of a plain transfer, and no one while the funding is unread", () => {
    expect(
      depositSender({ funding: "plain", fundingFromAddress: SENDER }, undefined, true),
    ).toEqual({ address: SENDER })
    expect(depositSender({ walletAddress: RELAYER }, undefined, true)).toBeUndefined()
  })

  it("names the scan's sender where the profile reads no fills", () => {
    expect(depositSender({ walletAddress: SENDER }, undefined, false)).toEqual({ address: SENDER })
  })

  it("names no one for a direct migration deposit, which the upgrade made", () => {
    const direct = { recipientCommitment: "0x01" } as const
    expect(depositSender({ direct, walletAddress: SENDER }, undefined, false)).toBeUndefined()
  })
})
