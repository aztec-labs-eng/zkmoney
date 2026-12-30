// @vitest-environment node
// Splitting a bill as its requester: the form, the split page and the ways to get paid, as the
// app reads them from the page's Stores.
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  type ContactRow,
  type PayDetails,
  type ReadonlyStore,
  type SplitRecord,
} from "@obsidion/front-core/headless"
import type { NewSplit } from "@obsidion/wallet-features/flows/splits/splits"
import { PAYMENT_REQUEST_NOTE_MAX_LEN } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  bankFormats,
  payWayChoices,
  payWaysOf,
  payWaysPublishing,
  removePayWay,
  savePayWay,
  type SavePayDetails,
} from "../src/app/payWays"
import { openSplitForms } from "../src/app/splitForm"
import { openSplitPages, splitPageOf } from "../src/app/splitPage"

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const DOLLAR = 10n ** 6n

/** Bob, saved as Bobby. */
const CONTACTS: readonly ContactRow[] = [
  { id: "bob", name: "Bobby", address: "0x0b", addressKind: "aztec-l2", tag: "bob" },
]

/** The store's latest value, while the test follows it. */
function watch<T>(store: ReadonlyStore<T>) {
  const stop = store.subscribe(() => {})
  return { now: () => store.get(), stop }
}

describe("the split form", () => {
  function form() {
    const made: NewSplit[] = []
    const forms = openSplitForms({
      flow: {
        create: async (split) => {
          made.push(split)
          return { index: 3, url: "https://wallet.test/split#a", unsent: [0] }
        },
        decimals: async () => 6,
        registered: async () => true,
        telemetry: { event: () => {} },
      },
      ownTag: memoryStore<string | undefined>("alice").readonly,
      contacts: memoryStore(CONTACTS).readonly,
      saved: memoryStore([1, 2]).readonly,
    })
    return { forms, made, view: watch(forms.view) }
  }

  it("shows the bill's figures as the web does, and creates the split its taps settle", async () => {
    const { forms, made, view } = form()
    expect(view.now()).toBeUndefined()
    await forms.action({ action: "open", total: "90", note: "Dinner" })
    await settle()
    expect(view.now()).toMatchObject({
      step: "form",
      ownTag: "alice",
      places: [{ payer: { open: true }, amount: "" }],
      figures: { ready: true, total: "$90.00", each: "$45.00", back: "$45.00" },
    })

    expect(await forms.action({ action: "add", typed: "@alice" })).toBe(false)
    expect(view.now()?.refusal).toBe("self")
    expect(await forms.action({ action: "add", typed: "@bob" })).toBe(true)
    await forms.action({ action: "more" })
    expect(view.now()).toMatchObject({
      places: [{ payer: { tag: "bob" }, title: "Bobby" }, { payer: { open: true } }],
      figures: { each: "$30.00", back: "$60.00" },
    })

    await forms.action({ action: "custom" })
    await forms.action({ action: "amount", place: 0, value: "50" })
    expect(view.now()?.figures).toMatchObject({ ready: false, left: "$20.00", over: true })
    await forms.action({ action: "amount", place: 0, value: "30" })
    await forms.action({ action: "next" })
    await forms.action({ action: "way", id: 2, on: false })
    expect(view.now()).toMatchObject({ step: "ways", ways: [1] })

    await forms.action({ action: "create" })
    expect(made).toEqual([
      {
        note: "Dinner",
        mineAtomic: 30n * DOLLAR,
        shares: [
          { payer: { tag: "bob" }, amountAtomic: 30n * DOLLAR },
          { payer: { open: true }, amountAtomic: 30n * DOLLAR },
        ],
        ways: [1],
      },
    ])
    expect(view.now()?.created).toEqual({ index: 3 })
    // The page opens with the unsent shares, whether the form closed first or not.
    await forms.action({ action: "close" })
    expect(view.now()).toBeUndefined()
    expect(forms.unsent(3)).toEqual([0])
    expect(forms.unsent(4)).toEqual([])
    view.stop()
  })

  it("cuts a note to the bytes a split holds, so a non-Latin one still creates", async () => {
    const { forms, view } = form()
    await forms.action({ action: "open" })
    await forms.action({ action: "note", value: "д".repeat(100) })
    expect(view.now()?.note).toBe("д".repeat(Math.floor(PAYMENT_REQUEST_NOTE_MAX_LEN / 2)))
    view.stop()
  })

  it("refuses a command while no form is open", async () => {
    const { forms } = form()
    await expect(forms.action({ action: "more" })).rejects.toThrow(WalletError)
  })
})

describe("the split page", () => {
  /** Alice's dinner: Bob owes $20, Cara paid $20, and one open place owes $20. */
  const dinner: SplitRecord = {
    index: 2,
    version: 1,
    createdAt: 1_700_000_000_000,
    note: "Dinner",
    token: { address: `0x${"1b".repeat(32)}`, decimals: 6, symbol: "USDC" },
    requester: { tag: "alice" },
    mineAtomic: 20n * DOLLAR,
    shares: [
      { payer: { tag: "bob" }, amountAtomic: 20n * DOLLAR, state: "owed" },
      { payer: { name: "Cara" }, amountAtomic: 20n * DOLLAR, state: "paid" },
      { payer: { open: true }, amountAtomic: 20n * DOLLAR, state: "owed" },
    ],
    payDetails: { seed: "0x01", methods: [1] },
    cancelled: false,
  }
  const sources = {
    requests: [],
    deposits: [],
    rows: [],
    operations: [],
    methods: [
      { id: 1, kind: "app" as const, app: "paypal" as const, handle: "alice@example.com" },
      { id: 2, kind: "other" as const, label: "Cash", details: "In person" },
    ],
  }
  const records = (...list: SplitRecord[]) => ({ records: list, loaded: true, failed: false })
  const flow = { url: "https://wallet.test/split#a", unsent: [0], busy: false }

  it("shows who paid and who owes, the unsent share, and the ways the split shows", () => {
    expect(splitPageOf(2, flow, false, records(dinner), sources, CONTACTS)).toEqual({
      index: 2,
      loaded: true,
      note: "Dinner",
      url: "https://wallet.test/split#a",
      count: 3,
      paidCount: 1,
      owed: "$60.00",
      paid: "$20.00",
      paidPercent: 33.3,
      each: "$20.00",
      paidRows: [
        {
          share: 1,
          who: { name: "Cara" },
          title: "Cara",
          amount: "$20.00",
          status: "paid",
        },
      ],
      owing: [
        {
          share: 0,
          who: { tag: "bob" },
          title: "Bobby",
          amount: "$20.00",
          status: "owed",
          unsent: true,
        },
      ],
      openAmounts: ["$20.00"],
      everyonePaid: false,
      cancelled: false,
      hasWays: true,
      busy: false,
    })
  })

  it("says the device holds no split once its records load", () => {
    expect(splitPageOf(9, flow, false, records(dinner), sources, CONTACTS)).toMatchObject({
      index: 9,
      loaded: false,
      missing: true,
    })
  })

  it("reads cancelled as soon as its cancel settles, before the feed sees it sent", async () => {
    const pages = openSplitPages({
      records: memoryStore(records(dinner)).readonly,
      feed: memoryStore({
        requests: [],
        deposits: { records: [] },
        rows: { records: [] },
        operations: { records: [] },
      } as never).readonly,
      methods: memoryStore(sources.methods).readonly,
      contacts: memoryStore(CONTACTS).readonly,
      flow: (_index, unsent, cancelled) =>
        ({
          state: memoryStore({ unsent, busy: false }).readonly,
          start: () => {},
          cancel: async () => cancelled(),
        } as never),
      unsent: () => [],
    })
    const view = watch(pages.view)
    await pages.action({ action: "open", index: 2 })
    expect(view.now()?.cancelled).toBe(false)
    await pages.action({ action: "cancel" })
    expect(view.now()?.cancelled).toBe(true)
    view.stop()
  })
})

describe("the ways to get paid", () => {
  /** `savePayDetails` over details kept in memory. */
  function store(): { save: SavePayDetails; details: () => PayDetails | undefined } {
    let details: PayDetails | undefined
    return {
      save: async (change) => {
        const result = change(details)
        if ("details" in result) details = result.details
        return result
      },
      details: () => details,
    }
  }

  it("saves a way under its new id, names what a field lacks, and removes it", async () => {
    const { save, details } = store()
    expect(await savePayWay(save, { kind: "app", app: "paypal", handle: "" })).toEqual({
      problems: { handle: "required" },
    })
    const noCountry = { kind: "bank", country: "", format: "", name: "Ada", fields: {} } as const
    expect(await savePayWay(save, noCountry)).toMatchObject({ problems: { country: "invalid" } })
    expect(await savePayWay(save, { kind: "app", app: "paypal", handle: "a@example.com" })).toEqual(
      { saved: true, id: 1 },
    )
    const cash = { kind: "other", label: "Cash", details: "In person" } as const
    expect(await savePayWay(save, cash, 1)).toEqual({ saved: true, id: 1 })
    expect(details()?.methods).toEqual([{ id: 1, ...cash }])
    await removePayWay(save, 1)
    expect(details()).toEqual({ lastId: 1, methods: [] })
    await expect(savePayWay(save, cash, 1)).rejects.toThrow(WalletError)
    await expect(savePayWay(save, { kind: "app", app: "nope", handle: "x" })).rejects.toThrow(
      WalletError,
    )
  })

  it("saves a pasted bank number as the web's field keeps it, without cutting it to length", async () => {
    const { save, details } = store()
    const iban = "FR14\u00a02004\u202f1010 0505 0001 3M02 606\n"
    const bank = { kind: "bank", country: "FR", format: "iban", name: "Ada" } as const
    expect(await savePayWay(save, { ...bank, fields: { iban } })).toEqual({ saved: true, id: 1 })
    expect(details()?.methods[0]).toMatchObject({
      fields: { iban: "FR1420041010050500013M02606" },
    })
    expect(
      await savePayWay(save, { ...bank, fields: { iban: "FR14 2004 1010 0505 0001 3M02 6061" } }),
    ).toMatchObject({ problems: { iban: "invalid" } })
  })

  it("projects pay ways, default country first, and publishing state from local or sent operations", () => {
    const choices = payWayChoices(["en-GB"])
    expect(choices.defaultCountry).toBe("GB")
    expect(choices.countries[0]?.code).toBe("GB")
    const record = {
      id: "current" as const,
      version: 1,
      lastId: 1,
      methods: [{ id: 1, kind: "app" as const, app: "paypal" as const, handle: "a@example.com" }],
      operationId: "op-1",
    }
    const op = (state: "local" | "sent" | "settled" | "failed") =>
      [{ operationId: "op-1", state }] as never
    expect(payWaysPublishing({ records: [record] }, op("local"))).toBe(true)
    expect(payWaysPublishing({ records: [record] }, op("sent"))).toBe(true)
    expect(payWaysPublishing({ records: [record] }, op("settled"))).toBe(false)
    expect(payWaysPublishing({ records: [record] }, op("failed"))).toBe(false)
    expect(payWaysOf({ records: [record], loaded: true }, true, choices)).toMatchObject({
      loaded: true,
      publishing: true,
      full: false,
      ways: [{ id: 1, kind: "app" }],
    })
  })

  it("lays out a country's bank formats as the web's form does", () => {
    const formats = bankFormats("GB")
    expect(formats.map((f) => f.id)).toEqual(["gb", "iban"])
    expect(formats[0]?.fields).toMatchObject([
      { key: "sortCode", placeholder: "##-##-##" },
      { key: "account", placeholder: "########" },
    ])
  })
})
