/** A split's page: each share's status from its request, and how a paid one was paid. */
import { expect, it } from "vitest"
import type {
  OperationRecord,
  PaymentRequest,
  SipaDeposit,
  SplitRecord,
  Transaction,
} from "@obsidion/front-core/headless"
import { requestLinkRow, splitPageView } from "../../../src/flows/splits/splitPage"

const USD = 10n ** 6n

const record: SplitRecord = {
  index: 2,
  version: 1,
  createdAt: 1_000,
  note: "Dinner",
  token: { address: "0x" + "1".repeat(64), decimals: 6, symbol: "USDC" },
  requester: { tag: "joe" },
  mineAtomic: 36n * USD,
  shares: [
    { payer: { tag: "ada" }, amountAtomic: 42n * USD, state: "owed" },
    { payer: { tag: "bo" }, amountAtomic: 24n * USD, state: "owed" },
    { payer: { name: "Sam" }, amountAtomic: 31n * USD, state: "owed" },
    { payer: { name: "Kit" }, amountAtomic: 27n * USD, state: "owed" },
    { payer: { open: true }, amountAtomic: 31n * USD, state: "owed" },
    { payer: { open: true }, amountAtomic: 11n * USD, state: "owed" },
  ],
  cancelled: false,
}

const request = (share: number, fields: Partial<PaymentRequest> = {}): PaymentRequest => ({
  id: "r" + share,
  contactTag: "",
  amountAtomic: "0",
  tokenDecimals: 6,
  asset: "USDC",
  direction: "outgoing",
  status: "pending",
  createdAt: 1_000,
  split: { index: record.index, share },
  ...fields,
})

const deposit = (fields: Partial<SipaDeposit>) => fields as SipaDeposit
const receive = (fields: object) => ({ action: "receive", ...fields } as unknown as Transaction)

const sources = {
  requests: [
    request(0, { status: "fulfilled", fulfillmentTxHash: "0xaa" }),
    request(1),
    request(2, { claimedPaid: { method: 4, at: 5_000 } }),
    request(3, { status: "fulfilled", paidOutside: true }),
    request(4, { status: "fulfilled", paidByDeposit: { sipaAddress: "0xSIPA" } }),
    request(5),
    { ...request(0), id: "other", split: { index: 9, share: 0 } },
  ],
  deposits: [deposit({ sipaAddress: "0xsipa", startTime: 3_000, fundingFromAddress: "0xFUND" })],
  rows: [receive({ txHash: "0xAA", timestamp: 4_000, from: "ada" })],
  methods: [{ id: 4, kind: "app" as const, app: "revolut" as const, handle: "joe" }],
  operations: [],
}

it("reads a cancel as cancelled only once its publish is sent, and a failed one as not cancelled", () => {
  const cancelled: SplitRecord = { ...record, cancelled: true, operationId: "op" }
  const at = (state: OperationRecord["state"]) =>
    splitPageView(cancelled, {
      ...sources,
      operations: [{ operationId: "op", state } as OperationRecord],
    }).cancelled
  expect(at("local")).toBe(false)
  expect(at("failed")).toBe(false)
  expect(at("sent")).toBe(true)
  expect(at("settled")).toBe(true)
  expect(splitPageView({ ...record, cancelled: true }, sources).cancelled).toBe(true)
  expect(splitPageView(record, sources).cancelled).toBe(false)
})

it("counts the paid shares and what they add up to", () => {
  expect(splitPageView(record, sources)).toMatchObject({
    count: 6,
    paidCount: 3,
    owed: 166n * USD,
    paid: 100n * USD,
    even: false,
    open: [{ share: 5, amount: 11n * USD }],
    everyonePaid: false,
  })
})

it("lists paid shares in the order they were paid, with how and by whom", () => {
  const { paidRows } = splitPageView(record, sources)
  expect(paidRows).toEqual([
    {
      share: 4,
      who: { address: "0xFUND" },
      amount: 31n * USD,
      status: "paid",
      via: "wallet",
      at: 3_000,
    },
    { share: 0, who: { tag: "ada" }, amount: 42n * USD, status: "paid", via: "zkMoney", at: 4_000 },
    { share: 3, who: { name: "Kit" }, amount: 27n * USD, status: "paidOutside" },
  ])
})

it("puts a share its payer says is paid first among those owing, with the way they named", () => {
  const { owing } = splitPageView(record, sources)
  expect(owing.map((row) => [row.share, row.status, row.method?.id])).toEqual([
    [2, "claimed", 4],
    [1, "owed", undefined],
  ])
})

it("shows a declined share as declined, and still to pay", () => {
  const requests = [
    ...sources.requests.filter((r) => r.id !== "r1"),
    request(1, { status: "declined" }),
  ]
  const view = splitPageView(record, { ...sources, requests })
  expect(view.owing.map((row) => [row.share, row.status])).toEqual([
    [2, "claimed"],
    [1, "declined"],
  ])
  expect(view.everyonePaid).toBe(false)
})

it("lists an open place its payer says is paid among those owing, out of the open places", () => {
  const requests = [
    ...sources.requests.filter((r) => r.id !== "r5"),
    request(5, { claimedPaid: { method: 4, at: 6_000 } }),
  ]
  const view = splitPageView(record, { ...sources, requests })
  expect(view.owing.map((row) => [row.share, row.status, row.who])).toEqual([
    [2, "claimed", { name: "Sam" }],
    [5, "claimed", { open: true }],
    [1, "owed", { tag: "bo" }],
  ])
  expect(view.open).toEqual([])
})

it("lets the requester mark any share still owed, an open place in an even split included", () => {
  const markable = (of: SplitRecord, requests: readonly PaymentRequest[]) => {
    const { owing, open, paidRows } = splitPageView(of, { ...sources, requests })
    return [...owing, ...open, ...paidRows].flatMap((r) => (r.markable ? [r.share] : [])).sort()
  }
  // Tagged share 1, claimed share 2 and open share 5. The rest are paid.
  expect(markable(record, sources.requests)).toEqual([1, 2, 5])

  const even = { ...record, shares: record.shares.map((s) => ({ ...s, amountAtomic: USD })) }
  const owed = record.shares.map((_, i) => request(i))
  expect(splitPageView(even, { ...sources, requests: owed })).toMatchObject({
    even: true,
    open: [{ share: 4 }, { share: 5 }],
  })
  expect(markable(even, owed)).toEqual([0, 1, 2, 3, 4, 5])

  const declined = owed.map((r, i) => (i === 1 ? { ...r, status: "declined" as const } : r))
  expect(markable(even, declined)).toEqual([0, 2, 3, 4, 5])
  expect(markable({ ...even, cancelled: true }, owed)).toEqual([])
  // Nothing to change until a new device has the share's request.
  expect(markable(even, [])).toEqual([])
})

it("reads a share with no request yet as the split records it", () => {
  const paid = {
    ...record,
    shares: record.shares.map((s) => ({ ...s, state: "paidOutside" as const })),
  }
  expect(splitPageView(paid, { ...sources, requests: [] })).toMatchObject({
    paidCount: 6,
    everyonePaid: true,
  })
})

it("reads a request link as one open place: open, claimed with its way to confirm, then confirmed", () => {
  const bank = {
    id: 1,
    kind: "bank",
    country: "GB",
    format: "gb",
    name: "Joe",
    fields: {},
  } as const
  const sources = { deposits: [], rows: [], methods: [bank] }
  const link = {
    ...request(0),
    split: undefined,
    kind: "link",
    amountAtomic: String(20n * USD),
  } as PaymentRequest
  expect(requestLinkRow(link, sources)).toEqual({
    share: 0,
    amount: 20n * USD,
    status: "owed",
    who: { open: true },
  })
  const claimed = { ...link, claimedPaid: { method: 1, at: 5 } }
  expect(requestLinkRow(claimed, sources)).toMatchObject({ status: "claimed", method: bank })
  const confirmed = { ...claimed, status: "fulfilled", paidOutside: true } as PaymentRequest
  expect(requestLinkRow(confirmed, sources).status).toBe("paidOutside")
  expect(requestLinkRow({ ...link, contactTag: "ada" }, sources).who).toEqual({ tag: "ada" })
})
