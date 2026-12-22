import {
  BANK_FORMATS,
  MAX_PAY_METHODS,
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

export const DEFAULT_PAY_APP: PayApp = "paypal"

export const defaultPayAppName = (): string => copy.apps[DEFAULT_PAY_APP]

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

export const payWayTitle = (method: PayMethod, countryName: (code: string) => string): string =>
  method.kind === "bank"
    ? fmt(copy.bankIn, { country: countryName(method.country) })
    : payWayName(method)

export const payWayInline = (method: PayMethod): string =>
  method.kind === "bank" ? copy.bankInline : payWayName(method)

const SUMMARY_NAMES = 3

export function payWaysSummary(methods: readonly PayMethod[]): string {
  const names = [...new Set(methods.map(payWayName))]
  const listed = names.slice(0, SUMMARY_NAMES).join(", ")
  return names.length > SUMMARY_NAMES ? fmt(copy.andMore, { names: listed }) : listed
}

type BankMethod = Extract<PayMethod, { kind: "bank" }>

const shown = (method: Pick<BankMethod, "format" | "country">, key: BankFieldKey, value: string) =>
  bankFieldText(bankEntry(key, method.format, method.country), value)

function bankNumbers(method: BankMethod): string[] {
  const { fields } = method
  if (method.format === "czLocal") return [`${fields.account}/${fields.bankCode}`]
  return BANK_FORMATS[method.format].fields.flatMap((field) => {
    const value = fields[field.key]
    return value ? [shown(method, field.key, value)] : []
  })
}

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

export function payWayAccount(method: PayMethod): string {
  if (method.kind !== "bank") return payWayDetail(method)
  const { fields } = method
  if (method.format === "czLocal") return [method.name, ...bankNumbers(method)].join(" · ")
  const key = (["account", "iban", "clabe", "cbu", "details"] as const).find((k) => fields[k])
  return key ? `${method.name} · ${shown(method, key, fields[key]!)}` : method.name
}

export function defaultBankCountry(locales: readonly string[]): string | undefined {
  for (const locale of locales) {
    const region = /[-_]([A-Za-z]{2})(?:[-_]|$)/.exec(locale)?.[1]?.toUpperCase()
    if (region && isBankCountry(region)) return region
  }
  return undefined
}

export type PayWayDraft =
  | {
      kind: "bank"
      country: string
      format: BankFormatId
      name: string
      fields: Partial<Record<BankFieldKey, string>>
    }
  | { kind: "app"; app: PayApp; handle: string }
  | { kind: "other"; label: string; details: string }

export type BankDraft = Extract<PayWayDraft, { kind: "bank" }>

export const bankDraft = (country: string): BankDraft => ({
  kind: "bank",
  country,
  format: bankFormatsFor(country)[0]!,
  name: "",
  fields: {},
})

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

export function draftInCountry(draft: BankDraft, country: string): BankDraft {
  const formats = bankFormatsFor(country)
  return { ...draft, country, format: formats.includes(draft.format) ? draft.format : formats[0]! }
}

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

export type PayWaySave = { details: PayDetails } | { problems: PayMethodProblems } | { full: true }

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

export const withoutPayWay = (details: PayDetails, id: number): PayDetails => ({
  lastId: details.lastId,
  methods: details.methods.filter((m) => m.id !== id),
})
