/**
 * The account's other ways to pay as screens show them: each method's name and details, and the
 * account's next details once a method is added, changed or removed.
 */
import {
  BANK_COUNTRIES,
  BANK_FORMATS,
  MAX_PAY_METHODS,
  PAY_APP_IDS,
  bankFormatsFor,
  isBankCountry,
  nextPayMethodId,
  parsePayMethod,
  type BankFieldKey,
  type BankFormatId,
  type PayApp,
  type PayDetails,
  type PayMethod,
  type PayMethodField,
  type PayMethodInput,
  type PayMethodProblems,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import copy from "../../payDetails/payWays.copy"
import { bankEntry, bankFieldText } from "./bankEntry"

/** The app a new app's form opens on. */
export const DEFAULT_PAY_APP: PayApp = "paypal"

/** The default app's name, as "PayPal". */
export const defaultPayAppName = (): string => copy.apps[DEFAULT_PAY_APP]

/** What the method is called: "Bank transfer", the app's name, or the label its owner gave it. */
export function payWayName(method: PayMethod): string {
  switch (method.kind) {
    case "bank":
      return copy.bank
    case "app":
      return copy.apps[method.app]
    case "crypto":
      return copy.networks[method.network]
    case "other":
      return method.label
  }
}

/** The method on the account's own lists: a bank account with its country, "Bank transfer · Czechia". */
export const payWayTitle = (method: PayMethod, countryName: (code: string) => string): string =>
  method.kind === "bank"
    ? fmt(copy.bankIn, { country: countryName(method.country) })
    : payWayName(method)

/** The method's name inside a sentence: "bank transfer", or the app's name. */
export const payWayInline = (method: PayMethod): string =>
  method.kind === "bank" ? copy.bankInline : payWayName(method)

/** The most names the summary lists before "and more". */
const SUMMARY_NAMES = 3

/** The ways as one line, each name once, at most three: "Bank transfer, Revolut, PayPal, and more". */
export function payWaysSummary(methods: readonly PayMethod[]): string {
  const names = [...new Set(methods.map(payWayName))]
  const listed = names.slice(0, SUMMARY_NAMES).join(", ")
  return names.length > SUMMARY_NAMES ? fmt(copy.andMore, { names: listed }) : listed
}

type BankMethod = Extract<PayMethod, { kind: "bank" }>

/** A bank number as its banks print it: a sort code "60-16-13", an IBAN in groups of four. */
const shown = (method: Pick<BankMethod, "format" | "country">, key: BankFieldKey, value: string) =>
  bankFieldText(bankEntry(key, method.format, method.country), value)

/** A bank account's numbers as its banks print them: a Czech or Slovak one as "1020905952/5500". */
function bankNumbers(method: BankMethod): string[] {
  const { fields } = method
  if (method.format === "czLocal") return [`${fields.account}/${fields.bankCode}`]
  return BANK_FORMATS[method.format].fields.flatMap((field) => {
    const value = fields[field.key]
    return value ? [shown(method, field.key, value)] : []
  })
}

/** What a payer needs beside the name: "Joe Andrews · 60-16-13 · 31926819", or the handle. */
export function payWayDetail(method: PayMethod): string {
  switch (method.kind) {
    case "bank":
      return [method.name, ...bankNumbers(method)].join(" · ")
    case "app":
      return method.handle
    case "crypto":
      return method.address
    case "other":
      return method.details
  }
}

/** The account a payment lands in, as the requester checks it: "Joe Andrews · 31926819". */
export function payWayAccount(method: PayMethod): string {
  if (method.kind !== "bank") return payWayDetail(method)
  const { fields } = method
  if (method.format === "czLocal") return [method.name, ...bankNumbers(method)].join(" · ")
  const key = (["account", "iban", "clabe", "cbu", "details"] as const).find((k) => fields[k])
  return key ? `${method.name} · ${shown(method, key, fields[key]!)}` : method.name
}

/** Every pay app, A to Z by name, as an app's picker lists them. */
export const PAY_APPS: readonly PayApp[] = [...PAY_APP_IDS].sort((a, b) =>
  copy.apps[a].localeCompare(copy.apps[b]),
)

/** A country's name in the device's language, by its ISO 3166 code: "Czechia". */
export function countryNames(locales: readonly string[]): (code: string) => string {
  const names = new Intl.DisplayNames([...locales, "en"], { type: "region" })
  return (code) => names.of(code) ?? code
}

/** Every country a bank account can be in, by its name in the device's language, A to Z. */
export function countryOptions(locales: readonly string[]): { code: string; name: string }[] {
  const name = countryNames(locales)
  return BANK_COUNTRIES.map((code) => ({ code, name: name(code) })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
}

/** The country a new bank account defaults to: the first of the device's locales that names one. */
export function defaultBankCountry(locales: readonly string[]): string | undefined {
  for (const locale of locales) {
    const region = /[-_]([A-Za-z]{2})(?:[-_]|$)/.exec(locale)?.[1]?.toUpperCase()
    if (region && isBankCountry(region)) return region
  }
  return undefined
}

/** A method as its form holds it, every field raw text. */
export type PayWayDraft =
  | {
      kind: "bank"
      country: string
      format: BankFormatId
      name: string
      fields: Partial<Record<BankFieldKey, string>>
    }
  | { kind: "app"; app: PayApp; handle: string }
  /** A way the account names itself: its name and what a payer needs. */
  | { kind: "other"; label: string; details: string }

export type BankDraft = Extract<PayWayDraft, { kind: "bank" }>

/** A new bank account in `country`, in the format its banks use first. */
export const bankDraft = (country: string): BankDraft => ({
  kind: "bank",
  country,
  format: bankFormatsFor(country)[0]!,
  name: "",
  fields: {},
})

/**
 * The form of a saved method; a method no form edits has none. A bank account's numbers read as
 * the field lays them out while they are typed, not as stored digits.
 */
export function draftOf(method: PayMethod): PayWayDraft | undefined {
  if (method.kind === "bank") {
    const { country, format, name } = method
    const fields = Object.fromEntries(
      Object.entries(method.fields).map(([key, value]) => [
        key,
        shown(method, key as BankFieldKey, value),
      ]),
    )
    return { kind: "bank", country, format, name, fields }
  }
  if (method.kind === "app") return { kind: "app", app: method.app, handle: method.handle }
  if (method.kind === "other")
    return { kind: "other", label: method.label, details: method.details }
  return undefined
}

/** The draft in another country, in that country's first format; typed fields carry over. */
export function draftInCountry(draft: BankDraft, country: string): BankDraft {
  const formats = bankFormatsFor(country)
  return { ...draft, country, format: formats.includes(draft.format) ? draft.format : formats[0]! }
}

/** The first field the form still needs filled, in the order the form shows them; none once all are. */
export function missingField(draft: PayWayDraft): PayMethodField | undefined {
  if (draft.kind === "app") return draft.handle.trim() ? undefined : "handle"
  if (draft.kind === "other")
    return !draft.label.trim() ? "label" : !draft.details.trim() ? "details" : undefined
  if (!draft.country) return "country"
  if (!draft.name.trim()) return "name"
  return BANK_FORMATS[draft.format].fields.find(
    (field) => !field.optional && !draft.fields[field.key]?.trim(),
  )?.key
}

export type PayWaySave =
  | { details: PayDetails }
  | { problems: PayMethodProblems }
  /** Every method the record holds, or every id, is taken. */
  | { full: true }

/**
 * The account's details with the drafted method saved: in place of method `id`, or as a new one
 * under the next id. Each field's problem when the draft doesn't check.
 */
export function withPayWay(
  details: PayDetails | undefined,
  draft: PayWayDraft,
  id?: number,
): PayWaySave {
  const methods = details?.methods ?? []
  const nextId = id ?? nextPayMethodId(details)
  if (nextId === undefined || (id === undefined && methods.length >= MAX_PAY_METHODS))
    return { full: true }
  const input: PayMethodInput =
    draft.kind === "bank"
      ? { ...draft, fields: { ...draft.fields } }
      : draft.kind === "app"
      ? { kind: "app", app: draft.app, handle: draft.handle }
      : { kind: "other", label: draft.label, details: draft.details }
  const parsed = parsePayMethod(nextId, input)
  if ("problems" in parsed) return parsed
  const saved =
    id === undefined
      ? [...methods, parsed.method]
      : methods.map((m) => (m.id === id ? parsed.method : m))
  return { details: { lastId: Math.max(details?.lastId ?? 0, nextId), methods: saved } }
}

/** The account's details without method `id`; its id is never given again. */
export const withoutPayWay = (details: PayDetails, id: number): PayDetails => ({
  lastId: details.lastId,
  methods: details.methods.filter((m) => m.id !== id),
})
