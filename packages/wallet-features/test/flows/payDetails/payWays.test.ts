/** The editor's model of the account's other ways to pay: adding, changing and removing a method. */
import { expect, it } from "vitest"
import { MAX_PAY_METHODS, type PayDetails, type PayMethod } from "@obsidion/front-core/headless"
import { fmt } from "../../../src/fmt"
import copy from "../../../src/payDetails/payWays.copy"
import {
  bankDraft,
  defaultBankCountry,
  draftInCountry,
  draftOf,
  missingField,
  payWayAccount,
  payWayDetail,
  payWayName,
  payWaysSummary,
  withPayWay,
  withoutPayWay,
  type PayWayDraft,
} from "../../../src/flows/payDetails/payWays"

const gb: PayWayDraft = {
  kind: "bank",
  country: "GB",
  format: "gb",
  name: "Joe Andrews",
  fields: { sortCode: "60-16-13", account: "3192 6819" },
}
const revolut: PayWayDraft = { kind: "app", app: "revolut", handle: "@joeandrews" }

const saved = (details: ReturnType<typeof withPayWay>): PayDetails => {
  if (!("details" in details)) throw new Error("not saved")
  return details.details
}

it("gives a new method the next id and never reuses a removed one", () => {
  const first = saved(withPayWay(undefined, gb))
  const second = saved(withPayWay(first, revolut))
  expect(second.methods.map((m) => m.id)).toEqual([1, 2])
  const removed = withoutPayWay(second, 2)
  const third = saved(withPayWay(removed, revolut))
  expect(third).toMatchObject({ lastId: 3, methods: [{ id: 1 }, { id: 3, kind: "app" }] })
})

it("stores a bank account's fields the way its format normalizes them", () => {
  const [method] = saved(withPayWay(undefined, gb)).methods
  expect(method).toMatchObject({ fields: { sortCode: "601613", account: "31926819" } })
})

it("changes a method in place under its own id", () => {
  const details = saved(withPayWay(saved(withPayWay(undefined, gb)), revolut))
  const changed = saved(withPayWay(details, { ...revolut, handle: "joe" }, 2))
  expect(changed.lastId).toBe(2)
  expect(changed.methods[1]).toMatchObject({ id: 2, handle: "joe" })
})

it("names each field that doesn't check, and saves nothing", () => {
  const result = withPayWay(undefined, {
    kind: "bank",
    country: "DE",
    format: "iban",
    name: "",
    fields: { iban: "DE00 0000 0000 0000 0000 00" },
  })
  expect(result).toEqual({ problems: { name: "required", iban: "invalid" } })
})

it("takes the Czech local form with its bank code", () => {
  const result = withPayWay(undefined, {
    kind: "bank",
    country: "CZ",
    format: "czLocal",
    name: "Jan Novák",
    fields: { account: "2000145399", bankCode: "0800" },
  })
  expect("details" in result).toBe(true)
})

it("refuses a new method once the record holds as many as it takes", () => {
  const methods: PayMethod[] = Array.from({ length: MAX_PAY_METHODS }, (_, i) => ({
    id: i + 1,
    kind: "app",
    app: "revolut",
    handle: "joe" + i,
  }))
  const full = { lastId: MAX_PAY_METHODS, methods }
  expect(withPayWay(full, revolut)).toEqual({ full: true })
  expect("details" in withPayWay(full, { ...revolut, handle: "joe" }, 1)).toBe(true)
})

it("names each way once in the summary", () => {
  const details = saved(withPayWay(saved(withPayWay(undefined, gb)), { ...gb, name: "Joe A" }))
  const all = saved(withPayWay(details, revolut)).methods
  expect(payWaysSummary(all)).toBe([payWayName(all[0]!), payWayName(all[2]!)].join(", "))
})

it("lists at most three names in the summary, then says there are more", () => {
  const apps = (["revolut", "paypal", "venmo", "wise"] as const).map((app) => ({
    ...revolut,
    app,
  }))
  const methods = apps.reduce<PayDetails | undefined>(
    (details, app) => saved(withPayWay(details, app)),
    undefined,
  )!.methods
  const names = methods.map(payWayName)
  expect(payWaysSummary(methods.slice(0, 3))).toBe(names.slice(0, 3).join(", "))
  expect(payWaysSummary(methods)).toBe(fmt(copy.andMore, { names: names.slice(0, 3).join(", ") }))
})

it("prints a sort code with its dashes beside the holder and account", () => {
  const [method] = saved(withPayWay(undefined, gb)).methods
  expect(payWayDetail(method!).split(" · ")).toEqual([gb.name, "60-16-13", "31926819"])
})

it("prints a Czech account as its banks do, the bank code after a slash", () => {
  const cz: PayWayDraft = {
    kind: "bank",
    country: "CZ",
    format: "czLocal",
    name: "Jan Beneš",
    fields: { account: "2000145399", bankCode: "0800" },
  }
  const [method] = saved(withPayWay(undefined, cz)).methods
  expect(payWayDetail(method!).split(" · ")).toEqual([cz.name, "2000145399/0800"])
  expect(payWayAccount(method!).split(" · ")).toEqual([cz.name, "2000145399/0800"])
})

it("defaults a new account to the first locale's country that has banks", () => {
  expect(defaultBankCountry(["en", "cs-CZ", "en-GB"])).toBe("CZ")
  expect(defaultBankCountry(["en", "fr"])).toBeUndefined()
})

it("keeps a format the next country takes, else uses that country's first", () => {
  const sk = draftInCountry({ ...bankDraft("CZ"), format: "iban" }, "SK")
  expect(sk.format).toBe("iban")
  expect(draftInCountry(bankDraft("CZ"), "US").format).toBe("us")
})

it("edits a bank, an app or a named method, and no other kind", () => {
  expect(draftOf({ id: 1, kind: "crypto", network: "evm", address: "0x1" })).toBeUndefined()
  expect(draftOf({ id: 1, kind: "app", app: "wise", handle: "joe" })).toEqual({
    kind: "app",
    app: "wise",
    handle: "joe",
  })
  expect(draftOf({ id: 1, kind: "other", label: "Venmo", details: "@joe" })).toEqual({
    kind: "other",
    label: "Venmo",
    details: "@joe",
  })
})

it("asks for a named method's name, then its details, and saves it once both are there", () => {
  const venmo: PayWayDraft = { kind: "other", label: "", details: "" }
  expect(missingField(venmo)).toBe("label")
  expect(missingField({ ...venmo, label: "Venmo" })).toBe("details")
  const done: PayWayDraft = { kind: "other", label: "Venmo", details: "@joe" }
  expect(missingField(done)).toBeUndefined()
  expect(draftOf(saved(withPayWay(undefined, done)).methods[0]!)).toEqual(done)
})

it("opens a saved account's numbers for editing as its row prints them, and saves them back", () => {
  const typed: PayWayDraft = { ...gb, fields: { sortCode: "01-02-03", account: "31926819" } }
  const method = saved(withPayWay(undefined, typed)).methods[0]!
  const draft = draftOf(method)
  expect(draft).toEqual({ ...typed, fields: { sortCode: "01-02-03", account: "31926819" } })
  expect(saved(withPayWay(undefined, draft!)).methods[0]).toEqual(method)
  const iban: PayWayDraft = {
    kind: "bank",
    country: "DE",
    format: "iban",
    name: "Joe Andrews",
    fields: { iban: "DE89 3704 0044 0532 0130 00" },
  }
  expect(draftOf(saved(withPayWay(undefined, iban)).methods[0]!)).toEqual(iban)
})
