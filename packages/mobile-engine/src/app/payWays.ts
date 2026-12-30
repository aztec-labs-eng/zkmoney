// The account's other ways to get paid (internal-docs/mobile/README.md, "Splitting a bill"): the
// `payWays` Store, as the web's PayWaysEditor and PayWayForm show them, and their saves through
// wallet-features' `savePayDetails`, which publishes with no passkey.
import { WalletError } from "@obsidion/core/errors"
import {
  BANK_FORMATS,
  MAX_PAY_METHODS,
  PAY_APP_IDS,
  bankFormatsFor,
  isBankCountry,
  nextPayMethodId,
  type BankFormatId,
  type OperationRecord,
  type PayApp,
  type PayDetails,
  type PayDetailsRecord,
} from "@obsidion/front-core/headless"
import { bankEntry, type BankEntry } from "@obsidion/wallet-features/flows/payDetails/bankEntry"
import {
  DEFAULT_PAY_APP,
  PAY_APPS,
  bankDraft,
  countryNames,
  countryOptions,
  defaultBankCountry,
  draftOf,
  payWayAccount,
  payWayDetail,
  payWayInline,
  payWayName,
  payWayTitle,
  withPayWay,
  withoutPayWay,
  type PayWayDraft,
  type PayWaySave,
} from "@obsidion/wallet-features/flows/payDetails/payWays"
import waysCopy from "@obsidion/wallet-features/payDetails/payWays.copy"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import type { EngineBankFormat, EnginePayWayDraft, EnginePayWays, PayWaySaved } from "../protocol"

/** `savePayDetails` over the account's Session. */
export type SavePayDetails = (
  change: (details: PayDetails | undefined) => PayWaySave,
) => Promise<PayWaySave>

/** What the forms offer whatever the account holds: its pay apps and its countries. */
export function payWayChoices(locales: readonly string[]): Pick<
  EnginePayWays,
  "apps" | "defaultApp" | "countries" | "defaultCountry"
> & {
  countryName: (code: string) => string
} {
  const defaultCountry = defaultBankCountry(locales)
  const countries = countryOptions(locales)
  const own = countries.find((c) => c.code === defaultCountry)
  return {
    countryName: countryNames(locales),
    apps: PAY_APPS.map((id) => ({ id, name: waysCopy.apps[id] })),
    defaultApp: DEFAULT_PAY_APP,
    countries: own ? [own, ...countries.filter((c) => c !== own)] : countries,
    ...(defaultCountry && { defaultCountry }),
  }
}

/** Whether the account's last save still publishes: its Operation is local or sent. */
export function payWaysPublishing(
  set: { records: readonly PayDetailsRecord[] },
  operations: readonly OperationRecord[],
): boolean {
  const id = set.records[0]?.operationId
  const op = id && operations.find((r) => r.operationId === id)
  return !!op && (op.state === "local" || op.state === "sent")
}

/** The `payWays` Store's value: the account's record, and whether its last save still publishes. */
export function payWaysOf(
  set: { records: readonly PayDetailsRecord[]; loaded: boolean },
  publishing: boolean,
  choices: ReturnType<typeof payWayChoices>,
): EnginePayWays {
  const { countryName, ...offered } = choices
  const record = set.records[0]
  const methods = record?.methods ?? []
  return {
    loaded: set.loaded,
    ways: methods.map((method) => {
      const draft = draftOf(method)
      return {
        id: method.id,
        kind: method.kind,
        name: payWayName(method),
        inline: payWayInline(method),
        account: payWayAccount(method),
        title: payWayTitle(method, countryName),
        detail: payWayDetail(method),
        ...(draft && { draft }),
      }
    }),
    full: methods.length >= MAX_PAY_METHODS || nextPayMethodId(record) === undefined,
    publishing,
    ...offered,
  }
}

const isBankFormat = (format: string): format is BankFormatId => Object.hasOwn(BANK_FORMATS, format)
const isPayApp = (app: string): app is PayApp => (PAY_APP_IDS as readonly string[]).includes(app)

/**
 * A bank number with only the characters the web's field keeps as it is typed (`typeBankField`), so
 * a paste with a non-breaking space or a line break saves as it does on the web. It isn't cut to
 * the field's length: a number one digit too long comes back as a problem, not saved as another.
 */
function bankFieldChars(entry: BankEntry | undefined, value: string): string {
  if (!entry) return value
  return entry.chars === "digits"
    ? value.replace(/\D/g, "")
    : value.replace(/[^A-Za-z0-9]/g, "").toUpperCase()
}

/**
 * The app's draft as wallet-features types it; an app the page doesn't know refuses. A bank draft
 * with no known format takes its country's first, as the web's form does, so an empty country
 * comes back as a problem.
 */
function draftFrom(draft: EnginePayWayDraft): PayWayDraft {
  if (draft.kind === "bank") {
    const format = isBankFormat(draft.format) ? draft.format : bankDraft(draft.country).format
    const fields = { ...draft.fields }
    for (const { key } of BANK_FORMATS[format].fields) {
      const value = fields[key]
      if (value !== undefined)
        fields[key] = bankFieldChars(bankEntry(key, format, draft.country), value)
    }
    return { ...draft, format, fields }
  }
  if (draft.kind === "app") {
    if (!isPayApp(draft.app)) throw new WalletError("invariant", `no pay app ${draft.app}`)
    return { kind: "app", app: draft.app, handle: draft.handle }
  }
  return { kind: "other", label: draft.label, details: draft.details }
}

/**
 * Saves `draft` in place of way `id`, or as a new way, as the web's editor saves it. A refused
 * field comes back with front-core's problem code.
 */
export async function savePayWay(
  save: SavePayDetails,
  draft: EnginePayWayDraft,
  id?: number,
): Promise<PayWaySaved> {
  const typed = draftFrom(draft)
  const result = await save((newest) => {
    if (id !== undefined && !newest?.methods.some((m) => m.id === id)) {
      throw new WalletError("invariant", `no pay way ${id} to update`)
    }
    return withPayWay(newest, typed, id)
  })
  if ("full" in result) return { full: true }
  if ("problems" in result) return { problems: result.problems }
  return { saved: true, id: id ?? result.details.methods.at(-1)!.id }
}

/** Removes way `id`, as the web's editor removes it; its id is never given again. */
export async function removePayWay(save: SavePayDetails, id: number): Promise<void> {
  await save((newest) => {
    if (!newest) throw new WalletError("invariant", "the account has no ways to remove")
    return { details: withoutPayWay(newest, id) }
  })
}

/** `country`'s bank account formats, its banks' first one first, as the web's form lays them out. */
export function bankFormats(country: string): EngineBankFormat[] {
  if (!isBankCountry(country)) throw new WalletError("invariant", `no bank country ${country}`)
  return bankFormatsFor(country).map((id) => ({
    id,
    // ponytail: only a country with several formats names them, as the web's picker shows them.
    label: (copy.formats as Partial<Record<BankFormatId, string>>)[id] ?? "",
    fields: BANK_FORMATS[id].fields.map(({ key, optional }) => {
      const placeholder = bankEntry(key, id, country)?.placeholder
      return {
        key,
        label: copy.fields[key],
        ...(optional && { optional: true as const }),
        ...(placeholder && { placeholder }),
      }
    }),
  }))
}
