// @vitest-environment node
/** What a payer sees on a split's link: who can still pay, and each of the requester's ways. */
import type { PayDetails, Split } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { payMethodPage } from "../../../src/flows/requests/payMethods"
import {
  settledAmount,
  shareAsk,
  splitLink,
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
  it("offers the owed shares on the list at their amounts, then one open place", () => {
    const picker = splitPicker(splitOf())
    expect(picker.settled).toBe(false)
    expect(picker).toMatchObject({ total: "$186.00", people: 6, even: true })
    expect(picker.choices).toEqual([
      { share: 1, name: "Bo", amount: "$31.00" },
      { share: 2, name: "sam", amount: "$31.00" },
      { share: 4, open: true },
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
    expect(splitPicker(splitOf({ shares })).even).toBe(false)
  })

  it("calls a split even only when each share is the even one, the requester's part taking the rest", () => {
    const owed = (amountAtomic: bigint) => ({
      payer: { name: "Bo" },
      amountAtomic,
      state: "owed" as const,
    })
    const thirds = splitOf({
      mineAtomic: 33_340_000n,
      shares: [owed(33_330_000n), owed(33_330_000n)],
    })
    expect(splitPicker(thirds)).toMatchObject({ total: "$100.00", people: 3, even: true })
    const mineMore = splitOf({
      mineAtomic: 50n * DOLLAR,
      shares: [owed(25n * DOLLAR), owed(25n * DOLLAR)],
    })
    expect(splitPicker(mineMore).even).toBe(false)
  })

  it("has no foot while nobody has paid and anyone can take the open place", () => {
    const shares = splitOf().shares.map((s) => ({ ...s, state: "owed" as const }))
    expect(splitPicker(splitOf({ shares })).foot).toBeUndefined()
  })

  it("asks nobody who they are when the list names nobody, but always when it names someone who owes", () => {
    const open = (state: "owed" | "paid") => ({
      payer: { open: true } as const,
      amountAtomic: 31n * DOLLAR,
      state,
    })
    expect(splitPicker(splitOf({ shares: [open("paid"), open("owed"), open("owed")] })).place).toBe(
      1,
    )
    const allPaid = splitOf().shares.map((s) =>
      "open" in s.payer ? s : { ...s, state: "paid" as const },
    )
    const picker = splitPicker(splitOf({ shares: allPaid }))
    expect(picker).toMatchObject({ place: 4, chosen: 4 })
    expect(picker.foot).toBeDefined()
    expect(splitPicker(splitOf()).place).toBeUndefined()
  })

  it("offers a signed-in payer the split lists their own owed share alone, and no open place", () => {
    expect(splitPicker(splitOf(), "sam", 4)).toMatchObject({
      own: true,
      chosen: 2,
      choices: [{ share: 2, name: "sam", amount: "$31.00" }],
    })
    const unpaid = splitOf()
      .shares.filter((s) => !("open" in s.payer))
      .map((s) => ({ ...s, state: "owed" as const }))
    expect(splitPicker(splitOf({ shares: unpaid }), "sam").foot).toBeUndefined()
  })

  it("lists every owed share for a signed-in payer the split doesn't name as owing", () => {
    const paid = splitOf().shares.map((s) =>
      "tag" in s.payer ? { ...s, state: "paid" as const } : s,
    )
    expect(splitPicker(splitOf({ shares: paid }), "sam")).toEqual(
      splitPicker(splitOf({ shares: paid })),
    )
    const named = splitOf({
      shares: [{ payer: { name: "bo" }, amountAtomic: 31n * DOLLAR, state: "owed" }],
    })
    expect(splitPicker(named, "bo")).toEqual(splitPicker(named))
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
    expect(picker.cancelled).toBe(cancelled)
    expect(picker.choices).toEqual([])
  })
})

describe("what everyone paid into a fully paid split", () => {
  it("adds every share, rounds the cents up and sets them apart", () => {
    const paid = (amountAtomic: bigint) =>
      ({ payer: { open: true }, amountAtomic, state: "paid" } as const)
    const split = splitOf({ shares: [paid(1_000n * DOLLAR), paid(359_145_001n), paid(0n)] })
    expect(settledAmount(split)).toEqual({ amount: "$1,359", cents: ".15" })
    expect(settledAmount(splitOf({ shares: [paid(31n * DOLLAR), paid(31n * DOLLAR)] }))).toEqual({
      amount: "$62",
      cents: ".00",
    })
  })
})

describe("a split's link as its reads stand", () => {
  const split = { ...splitOf(), version: 3 }
  const pending = { status: "pending", refreshing: true } as const

  it("waits for the split, and tells a split nobody published from one that failed to read", () => {
    expect(splitLink(pending, []).kind).toBe("loading")
    expect(splitLink({ status: "failed", error: 1, refreshing: false }, []).kind).toBe("failed")
    expect(splitLink({ status: "ready", value: null, refreshing: false }, []).kind).toBe("missing")
  })

  it("keeps showing the split a read again failed on", () => {
    const found = { status: "ready", value: split, error: 1, refreshing: false } as const
    expect(splitLink(found, [])).toMatchObject({ kind: "ready", split })
  })
})

describe("a share's page for one of the requester's ways", () => {
  const [bank, , , other] = DETAILS.methods

  it("leaves out the reference when the split has no note", () => {
    expect(
      payMethodPage(shareAsk(splitOf({ note: "" }), 1), bank!, (code) => code).details,
    ).toHaveLength(4)
  })

  it("copies the share's amount as a payer types it", () => {
    const shares = [{ payer: { name: "Bo" }, amountAtomic: 1_234_500_000n, state: "owed" as const }]
    const page = payMethodPage(shareAsk(splitOf({ shares }), 0), other!, (code) => code)
    expect(page.details.map(({ shown, value }) => [shown, value])).toEqual([
      [CASH, CASH],
      ["$1,234.50", "1234.50"],
      [NOTE, NOTE],
    ])
  })
})
