import { describe, expect, it } from "vitest"
import type { SpendShape } from "@obsidion/sdk"
import {
  payApprovals,
  planPreauthorizedMoves,
  preauthorizedTransfers,
} from "../../../src/core/rotation/preauthorizedMoves"

const DAI = 10n ** 18n
const shape = (notes: bigint[]): SpendShape => ({
  notes: [...notes].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0)),
  depositTotal: 0n,
  balance: notes.reduce((t, n) => t + n, 0n),
})

describe("planPreauthorizedMoves", () => {
  it("refunds the links first, then moves what the pay and the refunds leave, chunk by chunk", () => {
    const sends = planPreauthorizedMoves({
      pay: { token: "0xMAIN", amount: 2n * DAI },
      holdings: [
        { token: "0xmain", shape: shape([5n * DAI]), cap: 2n * DAI },
        { token: "0xshares", shape: shape([3n * DAI]), cap: 10n * DAI },
      ],
      links: [{ link: "link-1", token: "0xmain", amount: DAI }],
    })
    // Main keeps 3 DAI after paying, and the link's refund adds 1.
    expect(sends).toEqual([
      { link: "link-1" },
      { token: "0xmain", amount: 2n * DAI },
      { token: "0xmain", amount: 2n * DAI },
      { token: "0xshares", amount: 3n * DAI },
    ])
  })

  it("plans the transfers over the balance the pay leaves, across a chunk boundary", () => {
    // 3 DAI held is two chunks at a cap of 2 DAI; after a 1 DAI pay, 2 DAI is one.
    const transfers = preauthorizedTransfers({
      pay: { token: "0xmain", amount: DAI },
      holdings: [{ token: "0xmain", shape: shape([3n * DAI]), cap: 2n * DAI }],
      refunds: [],
    })
    expect(transfers).toEqual([{ token: "0xmain", amount: 2n * DAI }])
  })

  it("moves nothing of a holding the pay empties", () => {
    expect(
      planPreauthorizedMoves({
        pay: { token: "0xmain", amount: 2n * DAI },
        holdings: [{ token: "0xmain", shape: shape([2n * DAI]), cap: 2n * DAI }],
        links: [],
      }),
    ).toEqual([])
  })
})

describe("the approvals a pay that covers the moves takes", () => {
  it.each([
    // The pay's own signature holds its burn and the first three sends.
    { sends: 0, approvals: 1 },
    { sends: 1, approvals: 1 },
    { sends: 3, approvals: 1 },
    { sends: 4, approvals: 2 },
    { sends: 7, approvals: 2 },
    { sends: 8, approvals: 3 },
  ])("is $approvals for $sends sends", ({ sends, approvals }) => {
    expect(payApprovals(sends)).toBe(approvals)
  })
})
