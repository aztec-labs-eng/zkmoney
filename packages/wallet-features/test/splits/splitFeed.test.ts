/** The feed's lists with a split's share requests folded into one entry. */
import { expect, it } from "vitest"
import type {
  FeedItem,
  OperationRecord,
  PaymentRequest,
  SplitRecord,
} from "@obsidion/front-core/headless"
import {
  NO_SPLIT_CANCELS,
  SPLIT_FOLD_MS,
  selectCancellingSplits,
  withSplitEntries,
} from "../../src/splits/splitFeed"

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

it("dims a split while its cancel publishes, folds it once a view saw it sent, and lists a failed one as it was", () => {
  const cancelled = {
    index: 3,
    createdAt: 50,
    note: "Dinner",
    token: { decimals: 6 },
    shares: [
      { amountAtomic: 4n, state: "owed" },
      { amountAtomic: 6n, state: "paid" },
    ],
    cancelled: true,
    operationId: "op",
  } as unknown as SplitRecord
  const op = (state: OperationRecord["state"]) =>
    ({ operationId: "op", state } as unknown as OperationRecord)
  const held = selectCancellingSplits([cancelled], [op("local")], NO_SPLIT_CANCELS, 0)
  expect(held.entries).toMatchObject([
    { id: "split_3", going: "held", amount: { atomic: 4n, decimals: 6 }, count: 2, paidCount: 1 },
  ])
  const sent = selectCancellingSplits([cancelled], [op("sent")], held.seen, 1000)
  expect(sent.entries.map((e) => e.going)).toEqual(["now"])
  expect(selectCancellingSplits([cancelled], [op("sent")], sent.seen, 1000).seen).toBe(sent.seen)
  expect(
    selectCancellingSplits([cancelled], [op("sent")], sent.seen, 1000 + SPLIT_FOLD_MS).entries,
  ).toEqual([])
  expect(selectCancellingSplits([cancelled], [op("sent")], NO_SPLIT_CANCELS, 0).entries).toEqual([])
  const failed = selectCancellingSplits([cancelled], [op("failed")], held.seen, 1000)
  expect(failed.entries.map((e) => e.going)).toEqual([undefined])
})
