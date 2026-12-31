/** The splits everyone has paid, as the feed's history keeps them. */
import { expect, it } from "vitest"
import type { FeedItem, PaymentRequest, SplitRecord } from "@obsidion/front-core/headless"
import { withPaidSplits } from "../../../src/flows/splits/paidSplits"

const share = (state: string) => ({ payer: { open: true }, amountAtomic: 10n, state })
const bill = {
  index: 1,
  createdAt: 5,
  note: "Dinner",
  token: { decimals: 6 },
  shares: [share("paidOutside"), share("owed")],
  cancelled: false,
} as unknown as SplitRecord
const items = [
  { id: "a", ts: 9 },
  { id: "b", ts: 4 },
] as FeedItem[]
/** The request of the bill's last share. */
const last = (over: Partial<PaymentRequest>) =>
  [{ status: "fulfilled", split: { index: 1, share: 1 }, ...over }] as PaymentRequest[]

it("lists a split once everyone has paid, as their requests read before its record does", () => {
  const listed = withPaidSplits(items, [bill], last({}))
  expect(listed.map((item) => item.id)).toEqual(["a", "split_1", "b"])
  expect(listed[1]).toMatchObject({
    pending: false,
    index: 1,
    note: "Dinner",
    amount: { atomic: 20n, decimals: 6 },
    count: 2,
    paidCount: 2,
  })
})

it("dates a split by its last payment, one no row lists too, or its payer's word that they paid", () => {
  const paying = [
    { kind: "tx", id: "late", ts: 8, tx: { txHash: "0xlate" } },
    { kind: "paidLink", id: "early", ts: 6, request: { split: { index: 1, share: 0 } } },
  ] as unknown as FeedItem[]
  const listed = withPaidSplits(paying, [bill], last({ fulfillmentTxHash: "0xlate" }))
  expect(listed.map((item) => [item.id, item.ts])).toEqual([
    ["split_1", 8],
    ["late", 8],
    ["early", 6],
  ])
  const deposited = last({ paidByDeposit: { sipaAddress: "0xsipa", at: 9 } })
  expect(withPaidSplits(paying, [bill], deposited)[0]).toMatchObject({ id: "split_1", ts: 9 })
  const claimed = last({ paidOutside: true, claimedPaid: { method: 1, at: 10 } })
  expect(withPaidSplits(items, [bill], claimed)[0]).toMatchObject({ id: "split_1", ts: 10 })
})

it("dates each split one transaction paid a share of", () => {
  const paying = [{ kind: "tx", id: "both", ts: 8, tx: { txHash: "0xboth" } }] as FeedItem[]
  const requests = [1, 2].flatMap((index) =>
    last({ split: { index, share: 1 }, fulfillmentTxHash: "0xboth" }),
  )
  const listed = withPaidSplits(paying, [bill, { ...bill, index: 2 }], requests)
  expect(listed.map((item) => [item.id, item.ts])).toEqual([
    ["split_1", 8],
    ["split_2", 8],
    ["both", 8],
  ])
})

it("leaves out a split with a share owed, one whose last payment a reorg took, and a cancelled one", () => {
  const pending = last({ status: "pending" })
  expect(withPaidSplits(items, [bill], pending)).toEqual(items)
  const saved = { ...bill, shares: [share("paidOutside"), share("paid")] } as SplitRecord
  expect(withPaidSplits(items, [saved], pending)).toEqual(items)
  expect(withPaidSplits(items, [{ ...saved, cancelled: true }], [])).toEqual(items)
})
