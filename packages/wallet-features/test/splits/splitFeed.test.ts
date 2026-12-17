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
  withCancellingSplits,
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

it("marks a request link's split, which lists as a request link does", () => {
  const record = {
    index: 3,
    mineAtomic: 0n,
    shares: [{ payer: { open: true }, amountAtomic: 0n, state: "owed" }],
  } as unknown as SplitRecord
  const [entry] = withSplitEntries([request("r0", 5, { index: 3, share: 0 })], [record])
  expect(entry).toMatchObject({ kind: "split", index: 3, request: true })
})

it("dims a split while its cancel runs, folds it once a view saw it sent, and lists a failed one as it was", () => {
  const cancelled = {
    index: 1,
    shares: [{}, {}],
    cancelled: true,
    operationId: "op",
  } as unknown as SplitRecord
  const listed = withSplitEntries(
    [request("a", 9), request("s0", 5, { index: 1, share: 0 })],
    [cancelled],
  )
  const op = (state: OperationRecord["state"]) =>
    ({ operationId: "op", state } as unknown as OperationRecord)
  const going = (r: { listed: ReturnType<typeof withSplitEntries> }) =>
    r.listed.map((item) => (item.kind === "split" ? `split:${item.going}` : item.id))
  const held = withCancellingSplits(listed, [cancelled], [op("local")], NO_SPLIT_CANCELS, 0)
  expect(going(held)).toEqual(["a", "split:held"])
  const sent = withCancellingSplits(listed, [cancelled], [op("sent")], held.seen, 1000)
  expect(going(sent)).toEqual(["a", "split:now"])
  expect(withCancellingSplits(listed, [cancelled], [op("sent")], sent.seen, 1000).seen).toBe(
    sent.seen,
  )
  const after = 1000 + SPLIT_FOLD_MS
  expect(going(withCancellingSplits(listed, [cancelled], [op("sent")], sent.seen, after))).toEqual([
    "a",
  ])
  expect(
    going(withCancellingSplits(listed, [cancelled], [op("sent")], NO_SPLIT_CANCELS, 0)),
  ).toEqual(["a"])
  expect(going(withCancellingSplits(listed, [cancelled], [op("failed")], held.seen, 1000))).toEqual(
    ["a", "split:undefined"],
  )
})

it("lists a cancelling split once, however many of its shares are still open", () => {
  const cancelled = {
    index: 1,
    shares: [{}, {}, {}],
    cancelled: true,
    operationId: "op",
  } as unknown as SplitRecord
  const listed = withSplitEntries(
    [
      request("s0", 5, { index: 1, share: 0 }),
      request("a", 4),
      request("s1", 5, { index: 1, share: 1 }),
      request("s2", 5, { index: 1, share: 2 }),
    ],
    [cancelled],
  )
  const op = (state: OperationRecord["state"]) =>
    ({ operationId: "op", state } as unknown as OperationRecord)
  const ids = (r: { listed: ReturnType<typeof withSplitEntries> }) => r.listed.map((i) => i.id)
  const held = withCancellingSplits(listed, [cancelled], [op("local")], NO_SPLIT_CANCELS, 0)
  expect(ids(held)).toEqual(["split_1", "a"])
  expect(ids(withCancellingSplits(listed, [cancelled], [op("sent")], held.seen, 1))).toEqual([
    "split_1",
    "a",
  ])
})
