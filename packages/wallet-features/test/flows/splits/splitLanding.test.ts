// @vitest-environment node
/** What a payer sees on a split's link: who can still pay, and each of the requester's ways. */
import type { PayDetails, Split } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  payMethodPage,
  splitLink,
  splitPayMethods,
  splitPicker,
} from "../../../src/flows/splits/splitLanding"

const DOLLAR = 1_000_000n
const NOTE = "Dinner at Taberna"
const HOLDER = "Joe Andrews"
const CASH = "At the next dinner"

const splitOf = (over: Partial<Split> = {}): Split => ({
  createdAt: 1_800_000_000_000,
  note: NOTE,
  token: { address: `0x${"1b".repeat(32)}`, decimals: 6, symbol: "USDC" },
  requester: { tag: "honktheg00se" },
  mineAtomic: 31n * DOLLAR,
  shares: [
    { payer: { name: "Ada" }, amountAtomic: 31n * DOLLAR, state: "paid" },
    { payer: { name: "Bo" }, amountAtomic: 31n * DOLLAR, state: "owed" },
    { payer: { tag: "sam" }, amountAtomic: 31n * DOLLAR, state: "owed" },
    { payer: { open: true }, amountAtomic: 31n * DOLLAR, state: "paidOutside" },
    { payer: { open: true }, amountAtomic: 31n * DOLLAR, state: "owed" },
  ],
  cancelled: false,
  ...over,
})

const DETAILS: PayDetails = {
  lastId: 4,
  methods: [
    {
      id: 1,
      kind: "bank",
      country: "GB",
      name: HOLDER,
      format: "gb",
      fields: { sortCode: "601613", account: "31926819" },
    },
    { id: 2, kind: "app", app: "revolut", handle: "@joeandrews" },
    { id: 3, kind: "app", app: "pix", handle: "joe@example.com" },
    { id: 4, kind: "other", label: "Cash", details: CASH },
  ],
}

describe("the list a payer picks from", () => {
  it("offers the owed shares on the list, then one open place, each at its amount", () => {
    const picker = splitPicker(splitOf())
    expect(picker.settled).toBe(false)
    expect(picker.sameAmount).toBe(true)
    expect(picker.choices).toEqual([
      { share: 1, name: "Bo", amount: "$31.00" },
      { share: 2, name: "sam", amount: "$31.00" },
      { share: 4, amount: "$31.00" },
    ])
  })

  it("rounds a share's cents up, so the payer never sends short", () => {
    const shares = [{ payer: { name: "Bo" }, amountAtomic: 24_500_001n, state: "owed" as const }]
    expect(splitPicker(splitOf({ shares })).choices).toEqual([
      { share: 0, name: "Bo", amount: "$24.51" },
    ])
  })

  it("tells shares of different amounts apart", () => {
    const shares = [
      { payer: { name: "Bo" }, amountAtomic: 24_500_000n, state: "owed" as const },
      { payer: { name: "Sam" }, amountAtomic: 31n * DOLLAR, state: "owed" as const },
    ]
    expect(splitPicker(splitOf({ shares })).sameAmount).toBe(false)
  })

  it("has no foot while nobody has paid and anyone can take the open place", () => {
    const shares = splitOf().shares.map((s) => ({ ...s, state: "owed" as const }))
    expect(splitPicker(splitOf({ shares })).foot).toBeUndefined()
  })

  it("sends a payer who isn't listed to the requester when no place is open", () => {
    const shares = splitOf().shares.filter((s) => !("open" in s.payer))
    const unpaid = shares.map((s) => ({ ...s, state: "owed" as const }))
    expect(splitPicker(splitOf({ shares: unpaid })).foot).toBeDefined()
  })

  it.each([
    ["every share is paid", splitOf().shares.map((s) => ({ ...s, state: "paid" as const })), false],
    ["the requester stopped asking", splitOf().shares, true],
  ])("is settled when %s", (_, shares, cancelled) => {
    const picker = splitPicker(splitOf({ shares, cancelled }))
    expect(picker.settled).toBe(true)
    expect(picker.choices).toEqual([])
  })
})

describe("the requester's ways a split shows", () => {
  it("lists the ways the split names, in its order, leaving out any the record lost", () => {
    const split = splitOf({ payDetails: { seed: `0x${"0c".repeat(16)}`, methods: [2, 9, 1] } })
    expect(splitPayMethods(split, DETAILS).map((m) => m.id)).toEqual([2, 1])
  })

  it("shows none for a split that names none, or a record not read", () => {
    expect(splitPayMethods(splitOf(), DETAILS)).toEqual([])
    const split = splitOf({ payDetails: { seed: `0x${"0c".repeat(16)}`, methods: [1] } })
    expect(splitPayMethods(split, null)).toEqual([])
  })
})

describe("a split's link as its reads stand", () => {
  const split = {
    ...splitOf({ payDetails: { seed: `0x${"0c".repeat(16)}`, methods: [2] } }),
    version: 3,
  }
  const details = { ...DETAILS, version: 1 }
  const pending = { status: "pending", refreshing: true } as const

  it("waits for the split, and tells a split nobody published from one that failed to read", () => {
    expect(splitLink(pending, pending).kind).toBe("loading")
    expect(splitLink({ status: "failed", error: 1, refreshing: false }, pending).kind).toBe(
      "failed",
    )
    expect(splitLink({ status: "ready", value: null, refreshing: false }, pending).kind).toBe(
      "missing",
    )
  })

  it("keeps showing the split a read again failed on, its ways once they are read", () => {
    const found = { status: "ready", value: split, error: 1, refreshing: false } as const
    expect(splitLink(found, pending)).toMatchObject({ kind: "ready", methods: [] })
    const read = { status: "ready", value: details, refreshing: false } as const
    expect(splitLink(found, read)).toMatchObject({ kind: "ready", methods: [{ id: 2 }] })
  })
})

describe("a way's page", () => {
  const [bank, revolut, pix, other] = DETAILS.methods

  it("copies a bank's details as stored, and shows them as the bank prints them", () => {
    const page = payMethodPage(splitOf(), 1, bank!)
    expect(page.details.map(({ shown, value }) => [shown, value])).toEqual([
      [HOLDER, HOLDER],
      ["60-16-13", "601613"],
      ["31926819", "31926819"],
      [NOTE, NOTE],
    ])
    expect(page.open).toBeUndefined()
  })

  it("leaves out the reference when the split has no note", () => {
    expect(payMethodPage(splitOf({ note: "" }), 1, bank!).details).toHaveLength(3)
  })

  it("opens an app's own pay page for the handle, where the app has one", () => {
    expect(payMethodPage(splitOf(), 1, revolut!).open?.href).toBe("https://revolut.me/joeandrews")
    expect(payMethodPage(splitOf(), 1, pix!).open).toBeUndefined()
  })

  it("copies the share's amount as a payer types it", () => {
    const shares = [{ payer: { name: "Bo" }, amountAtomic: 1_234_500_000n, state: "owed" as const }]
    const page = payMethodPage(splitOf({ shares }), 0, other!)
    expect(page.details.map(({ shown, value }) => [shown, value])).toEqual([
      [CASH, CASH],
      ["$1,234.50", "1234.50"],
      [NOTE, NOTE],
    ])
  })
})
