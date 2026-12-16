/** The feed's lists with a split's share requests folded into one entry. */
import { expect, it } from "vitest"
import type { FeedItem, PaymentRequest, SplitRecord } from "@obsidion/front-core/headless"
import { withSplitEntries } from "../../src/splits/splitFeed"

const request = (id: string, ts: number, split?: { index: number; share: number }): FeedItem => {
  const row: PaymentRequest = {
    id,
    contactTag: "",
    amountAtomic: "0",
    tokenDecimals: 6,
    asset: "USDC",
    direction: "outgoing",
    status: "pending",
    createdAt: ts,
    note: "Dinner",
    ...(split && { split }),
  }
  return {
    kind: "request",
    id,
    ts,
    direction: "in",
    pending: true,
    request: row,
    role: "outgoingLink",
    amount: { atomic: 10n, decimals: 6 },
    detected: false,
  }
}

const split = { index: 1, shares: [{}, {}, {}, {}] } as unknown as SplitRecord

it("folds a split's unpaid shares into one entry where its first one lists", () => {
  const items = [
    request("a", 9),
    request("s0", 5, { index: 1, share: 0 }),
    request("b", 4),
    request("s2", 5, { index: 1, share: 2 }),
    request("t0", 3, { index: 7, share: 0 }),
  ]
  const listed = withSplitEntries(items, [split])
  expect(listed.map((item) => item.id)).toEqual(["a", "split_1", "b", "split_7"])
  expect(listed[1]).toMatchObject({
    kind: "split",
    index: 1,
    note: "Dinner",
    amount: { atomic: 20n, decimals: 6 },
    count: 4,
    paidCount: 2,
  })
  expect(listed[3]).toMatchObject({ index: 7 })
  expect(listed[3]).not.toHaveProperty("count")
})

it("marks a request link's split, which lists as a request link does", () => {
  const record = {
    index: 3,
    mineAtomic: 0n,
    shares: [{ payer: { open: true }, amountAtomic: 0n, state: "owed" }],
  } as unknown as SplitRecord
  const [entry] = withSplitEntries([request("r0", 5, { index: 3, share: 0 })], [record])
  expect(entry).toMatchObject({ kind: "split", index: 3, request: true })
})
