/** The split bill's usage events: what each carries, and that nothing names the split or a person. */
import { expect, it } from "vitest"
import type { PaymentRequest, PayMethod, Split } from "@obsidion/front-core/headless"
import { splitChanged, splitCreated } from "../../../src/flows/splits/splitFunnel"

const USD = 10n ** 6n
const SPLIT: Split = {
  createdAt: 0,
  note: "Dinner",
  token: { address: "0x" + "aa".repeat(32), decimals: 6, symbol: "USDC" },
  requester: { tag: "joe" },
  mineAtomic: 30n * USD,
  shares: [
    { payer: { tag: "ada" }, amountAtomic: 30n * USD, state: "owed" },
    { payer: { name: "Sam" }, amountAtomic: 30n * USD, state: "owed" },
    { payer: { open: true }, amountAtomic: 30n * USD, state: "owed" },
  ],
  payDetails: { seed: "0x" + "11".repeat(16), methods: [1, 2] },
  cancelled: false,
}
const METHODS: PayMethod[] = [
  { id: 1, kind: "app", app: "revolut", handle: "@joe" },
  { id: 2, kind: "bank", country: "CZ", name: "Joe", format: "iban", fields: {} },
]

/** SPLIT with share `share` in `state`, and its other shares as `shares` leaves them. */
const withShare = (
  split: Split,
  share: number,
  state: Split["shares"][number]["state"],
): Split => ({
  ...split,
  shares: split.shares.map((s, i) => (i === share ? { ...s, state } : s)),
})

/** Share `share`'s outgoing request, fulfilled as `paid` says. */
const request = (share: number, paid: Partial<PaymentRequest>): PaymentRequest =>
  ({
    id: `r${share}`,
    direction: "outgoing",
    status: "fulfilled",
    split: { index: 4, share },
    ...paid,
  } as PaymentRequest)

it.each([
  {
    what: "an even split with a tag, a name and an open place",
    split: SPLIT,
    props: {
      people: 4,
      amount_bucket: "<500",
      even: true,
      tagged_shares: 1,
      named_shares: 1,
      open_shares: 1,
      pay_ways: 2,
    },
  },
  {
    what: "custom amounts and no other ways to pay",
    split: {
      ...SPLIT,
      mineAtomic: 2n * USD,
      shares: [{ payer: { tag: "ada" }, amountAtomic: 3n * USD, state: "owed" as const }],
      payDetails: undefined,
    },
    props: {
      people: 2,
      amount_bucket: "<10",
      even: false,
      tagged_shares: 1,
      named_shares: 0,
      open_shares: 0,
      pay_ways: 0,
    },
  },
])(
  "reports $what created by its size, its bill's range and its shares' kinds",
  ({ split, props }) => {
    expect(splitCreated(split)).toEqual({ name: "split_created", props })
  },
)

it.each([
  {
    what: "from a zk.money balance",
    share: 0,
    state: "paid",
    paid: {},
    props: { paid_via: "zkmoney", payer: "tag" },
  },
  {
    what: "at a deposit address",
    share: 2,
    state: "paid",
    paid: { paidByDeposit: { sipaAddress: "0x" + "22".repeat(20) } },
    props: { paid_via: "ethereum", payer: "open" },
  },
  {
    what: "with the requester's Revolut",
    share: 1,
    state: "paidOutside",
    paid: { paidOutside: true, claimedPaid: { method: 1, at: 0 } },
    props: { paid_via: "other_way", pay_way: "revolut", payer: "name" },
  },
  {
    what: "by the requester's bank",
    share: 1,
    state: "paidOutside",
    paid: { paidOutside: true, claimedPaid: { method: 2, at: 0 } },
    props: { paid_via: "other_way", pay_way: "bank", payer: "name" },
  },
  {
    what: "another way no payer named",
    share: 1,
    state: "paidOutside",
    paid: { paidOutside: true },
    props: { paid_via: "other_way", payer: "name" },
  },
] as const)(
  "reports a share paid $what, with its amount's range",
  ({ share, state, paid, props }) => {
    const next = withShare(SPLIT, share, state)
    expect(splitChanged([SPLIT], next, 4, [request(share, paid)], METHODS)).toEqual([
      { name: "split_share_paid", props: { ...props, amount_bucket: "<50" } },
    ])
  },
)

it("reports the last share paid and the split settled, but no share an earlier version holds paid", () => {
  const twoPaid = withShare(withShare(SPLIT, 0, "paid"), 1, "paidOutside")
  const allPaid = withShare(twoPaid, 2, "paid")
  const events = splitChanged([SPLIT, twoPaid], allPaid, 4, [request(2, {})], METHODS)
  expect(events).toEqual([
    {
      name: "split_share_paid",
      props: { paid_via: "zkmoney", payer: "open", amount_bucket: "<50" },
    },
    { name: "split_settled", props: { people: 4, amount_bucket: "<500" } },
  ])
  expect(splitChanged([allPaid], allPaid, 4, [], METHODS)).toEqual([])
})

it("reports a cancel once, with how many shares were paid and owed", () => {
  const cancelled = { ...withShare(SPLIT, 0, "paid"), cancelled: true }
  expect(splitChanged([withShare(SPLIT, 0, "paid")], cancelled, 4, [], METHODS)).toEqual([
    { name: "split_cancelled", props: { paid_shares: 1, owed_shares: 2 } },
  ])
  expect(splitChanged([cancelled], cancelled, 4, [], METHODS)).toEqual([])
})
