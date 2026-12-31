// @vitest-environment node
/** What a payer sees on a split's link: who can still pay, and each of the requester's ways. */
import type { PayDetails, Split } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { fmt } from "../../../src/fmt"
import { payMethodPage } from "../../../src/flows/requests/payMethods"
import {
  anyAmountSend,
  billTitle,
  paidTitle,
  settledAmount,
  shareAsk,
  shareHeading,
  splitLink,
  splitPicker,
} from "../../../src/flows/splits/splitLanding"
import requestCopy from "../../../src/requests/RequestLandingScreen/RequestLandingScreen.copy"
import copy from "../../../src/splits/SplitLandingScreen/SplitLandingScreen.copy"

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
  it("offers the owed shares on the list at their amounts, then who paid by name, and the open place apart", () => {
    const picker = splitPicker(splitOf())
    expect(picker.settled).toBe(false)
    expect(picker).toMatchObject({
      total: "$186.00",
      people: 6,
      caption: fmt(copy.caption, { total: "$186.00", count: 6 }),
      open: 4,
    })
    expect(picker.choices).toEqual([
      { share: 1, name: "Bo", amount: "$31.00" },
      { share: 2, name: "sam", amount: "$31.00" },
    ])
    expect(picker.paid).toEqual([{ name: "honktheg00se.zk.money" }, { name: "Ada" }])
  })

  it("lists the requester as paid by the name they go by, over their zk.money name, unless they kept nothing", () => {
    const named = splitOf({ requester: { tag: "honktheg00se", name: "Honk" } })
    expect(splitPicker(named).paid[0]).toEqual({ name: "Honk", detail: "honktheg00se.zk.money" })
    expect(splitPicker(splitOf({ mineAtomic: 0n })).paid).toEqual([{ name: "Ada" }])
  })

  it("offers a payer not on the list the open places by amount, once each, then the paid ones, when the amounts differ", () => {
    const place = (dollars: bigint, state: "owed" | "paid" = "owed") =>
      ({ payer: { open: true }, amountAtomic: dollars * DOLLAR, state } as const)
    const shares = [place(20n), place(20n), place(30n, "paid"), place(40n)]
    expect(splitPicker(splitOf({ shares })).places).toEqual([
      { share: 0, amount: "$20.00", paid: false },
      { share: 3, amount: "$40.00", paid: false },
      { share: 2, amount: "$30.00", paid: true },
    ])
    expect(splitPicker(splitOf()).places).toBeUndefined()
  })

  it("shows every amount the open places asked, even with one left, and takes none unasked", () => {
    const place = (dollars: bigint, state: "owed" | "paid") =>
      ({ payer: { open: true }, amountAtomic: dollars * DOLLAR, state } as const)
    const picker = splitPicker(splitOf({ shares: [place(10n, "paid"), place(20n, "owed")] }))
    expect(picker.places).toEqual([
      { share: 1, amount: "$20.00", paid: false },
      { share: 0, amount: "$10.00", paid: true },
    ])
    expect(picker.place).toBeUndefined()
    const same = [place(10n, "paid"), place(10n, "owed")]
    expect(splitPicker(splitOf({ shares: same }))).toMatchObject({ place: 1 })
  })

  it("lets a payer beside someone on the list pick any open amount", () => {
    const place = (dollars: bigint) =>
      ({ payer: { open: true }, amountAtomic: dollars * DOLLAR, state: "owed" } as const)
    const named = { payer: { name: "Bo" }, amountAtomic: 5n * DOLLAR, state: "owed" } as const
    const shares = [named, place(10n), place(20n)]
    expect(splitPicker(splitOf({ shares }), undefined, 2).chosen).toBe(2)
  })

  it("rounds a share's cents up, so the payer never sends short", () => {
    const shares = [{ payer: { name: "Bo" }, amountAtomic: 24_500_001n, state: "owed" as const }]
    expect(splitPicker(splitOf({ shares })).choices).toEqual([
      { share: 0, name: "Bo", amount: "$24.51" },
    ])
  })

  it("lets the payer take the open place by its link, and Continue pays it", () => {
    expect(splitPicker(splitOf(), undefined, 4).chosen).toBe(4)
    expect(splitPicker(splitOf(), undefined, 0).chosen).toBeUndefined()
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
    expect(picker.paid.map((row) => row.name)).toEqual([
      "honktheg00se.zk.money",
      "Ada",
      "Bo",
      "sam",
    ])
    expect(splitPicker(splitOf()).place).toBeUndefined()
  })

  it("offers a signed-in payer the split lists their own owed share alone, and no open place", () => {
    const picker = splitPicker(splitOf(), "sam", 4)
    expect(picker).toMatchObject({
      own: true,
      chosen: 2,
      choices: [{ share: 2, name: "sam", amount: "$31.00" }],
      paid: [],
    })
    expect(picker.open).toBeUndefined()
    expect(picker.ask).toBeUndefined()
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

  it("sends a payer who isn't listed to the requester only when no place is open", () => {
    expect(splitPicker(splitOf()).ask).toBeUndefined()
    const shares = splitOf().shares.filter((s) => !("open" in s.payer))
    expect(splitPicker(splitOf({ shares })).ask).toBe(fmt(copy.askToAdd, { tag: "honktheg00se" }))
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

describe("a request link's split, as its payer opens it", () => {
  const requestOf = (amountAtomic: bigint, note = NOTE) =>
    splitOf({
      note,
      mineAtomic: 0n,
      requester: { tag: "honktheg00se", address: "0xabc" },
      shares: [{ payer: { open: true }, amountAtomic, state: "owed" }],
    })

  it("reads as the long link: who to pay, the amount and the note", () => {
    expect(shareHeading(requestOf(5n * DOLLAR), 0)).toEqual({
      title: fmt(requestCopy.payTag, { tag: "honktheg00se" }),
      amount: "$5.00",
      caption: NOTE,
    })
    expect(billTitle(requestOf(5n * DOLLAR, ""))).toBe(requestCopy.title)
    expect(paidTitle(requestOf(5n * DOLLAR), 0)).toBe(
      fmt(requestCopy.youPaidTag, { tag: "honktheg00se", amount: "$5.00" }),
    )
  })

  it("asks no amount for any amount", () => {
    const any = requestOf(0n)
    expect(shareHeading(any, 0)).not.toHaveProperty("amount")
    expect(shareAsk(any, 0)).not.toHaveProperty("amountAtomic")
    expect(paidTitle(any, 0)).toBe(copy.paidRow)
  })

  it("hands a signed-in payer to the send screen, which asks the amount", () => {
    const seed = new Uint8Array(32).fill(7)
    const send = anyAmountSend(requestOf(0n), seed, "/split#abc")
    expect(send.to).toBe("/contacts/honktheg00se/send")
    expect(send.state.request).toMatchObject({
      tag: "honktheg00se",
      amount: "",
      source: "link",
      requesterPin: "0xabc",
      note: NOTE,
      link: "/split#abc",
    })
    expect(send.state.request?.id).toMatch(/^0x/)
  })

  it("keeps a split's heading for a split", () => {
    expect(shareHeading(splitOf(), 4).title).toBe(fmt(copy.payTag, { tag: "honktheg00se" }))
    expect(billTitle(splitOf({ note: "" }))).toBe(copy.title)
  })
})
