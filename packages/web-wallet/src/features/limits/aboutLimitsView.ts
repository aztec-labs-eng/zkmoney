/**
 * View model for the About limits sheet; its words live in `limitsCopy`. The sheet explains the
 * per-transaction product maximum and the account's sponsored-transaction allowance. Every value is
 * supplied by its owner; a value that was not read stays unknown rather than falling back to a default.
 */
import type { AllowanceUsage } from "@obsidion/front-core"
import type { IconName } from "@obsidion/web-ds"
import { formatPeriod } from "../allowance/allowanceView"
import * as copy from "./limitsCopy"

/** Product maximum for one kind of transaction, as the product-limit policy defines it. */
export interface OperationLimitFact {
  /** Decimal USD string. Deposits count the value sent, withdrawals the balance debit; both include fees. */
  maximumUsd: string
}

export interface ProductLimitFacts {
  send?: OperationLimitFact
  deposit?: OperationLimitFact
  withdrawal?: OperationLimitFact
}

/**
 * `maxTx` and `refillPeriodSeconds` are the rail's configured allowance and renewal period.
 * `renewal-unknown`: none stored on a renewing rail; the read cannot tell whether the next eligible
 * action starts a new allowance. `spent`: none stored on a rail that never renews. `usage`: what
 * spent the current allowance, when it could be read.
 */
export type SponsorshipFacts =
  | { state: "loading" | "unavailable" | "unsupported" | "no-account" }
  | { state: "not-subscribed"; maxTx: number; renews?: boolean; refillPeriodSeconds?: number }
  | {
      state: "available"
      uses: number
      maxTx?: number
      renews?: boolean
      refillPeriodSeconds?: number
      usage?: AllowanceUsage
    }
  | {
      state: "renewal-unknown"
      maxTx: number
      refillPeriodSeconds?: number
      usage?: AllowanceUsage
    }
  | { state: "spent"; usage?: AllowanceUsage }

export type SponsorshipState = SponsorshipFacts["state"]

export interface AboutLimitsFacts {
  product: ProductLimitFacts
  sponsorship: SponsorshipFacts
}

export type LimitsStatusIcon = Extract<
  IconName,
  "hourglass" | "check-circle" | "alert-triangle" | "info-circle" | "x-circle"
>

export interface LimitsRow {
  label: string
  value: string
}

export interface LimitsSectionView<S extends string> {
  state: S
  /** Live-region text. It holds the state only, so a clock change is not announced. */
  status?: { text: string; icon: LimitsStatusIcon }
  rows: LimitsRow[]
  notes: string[]
}

export interface AboutLimitsView {
  operation: LimitsSectionView<"known" | "partial" | "unknown">
  sponsorship: LimitsSectionView<SponsorshipState> & { canRetry: boolean }
}

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")

function usdLabel(decimal: string): string | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(decimal)
  if (!match) return undefined
  const cents = match[2]?.replace(/0+$/, "")
  return `$${group(match[1])}${cents ? `.${cents.padEnd(2, "0")}` : ""}`
}

function operationView(product: ProductLimitFacts): AboutLimitsView["operation"] {
  const kinds = ["send", "deposit", "withdrawal"] as const
  const maxima = kinds.map((kind) => {
    const fact = product[kind]
    return fact && usdLabel(fact.maximumUsd)
  })
  const known = maxima.filter(Boolean).length
  return {
    state: known === kinds.length ? "known" : known > 0 ? "partial" : "unknown",
    rows: kinds.map((kind, i) => ({
      label: copy.LIMIT_ROW[kind],
      value: maxima[i] ?? copy.UNAVAILABLE,
    })),
    notes: known > 0 ? [copy.LIMIT_FEES_NOTE, copy.LIMIT_SPLIT_NOTE] : [],
  }
}

// The contract renews only a used-up allowance, on the first eligible action once the period has
// passed; while uses remain, each action spends one.
function renewsRow(
  renews: boolean | undefined,
  refillPeriodSeconds: number | undefined,
  since: Parameters<typeof copy.renewsAfter>[1],
) {
  const value =
    renews === undefined
      ? copy.RENEWS_VALUE.unknown
      : !renews
      ? copy.RENEWS_VALUE.no
      : refillPeriodSeconds
      ? copy.renewsAfter(formatPeriod(refillPeriodSeconds), since)
      : copy.RENEWS_VALUE.whenUsedUp
  return { label: copy.SPONSORSHIP_ROW.renews, value }
}

const renewalNotes = (renews: boolean | undefined) =>
  renews ? [copy.RENEWAL_NOTE] : renews === false ? [copy.NO_RENEWAL_NOTE] : []

const status = (text: string, icon: LimitsStatusIcon) => ({ text, icon })

function usageRows(usage: AllowanceUsage | undefined): LimitsRow[] {
  if (!usage) return []
  return [
    { label: copy.SPONSORSHIP_ROW.usedByYou, value: String(usage.yours) },
    { label: copy.SPONSORSHIP_ROW.usedByAddresses, value: String(usage.depositAddresses) },
  ]
}

function sponsorshipView(sponsorship: SponsorshipFacts): AboutLimitsView["sponsorship"] {
  const section = (
    text: string,
    icon: LimitsStatusIcon,
    rows: LimitsRow[] = [],
    notes: string[] = [],
  ): AboutLimitsView["sponsorship"] => ({
    state: sponsorship.state,
    status: status(text, icon),
    rows,
    notes: [copy.ALLOWANCE_SCOPE, ...notes],
    canRetry: sponsorship.state === "unavailable",
  })
  switch (sponsorship.state) {
    case "loading":
      return section(copy.SPONSORSHIP_STATUS.loading, "hourglass")
    case "unavailable":
      return section(copy.SPONSORSHIP_STATUS.unavailable, "alert-triangle")
    case "unsupported":
      return section(copy.SPONSORSHIP_STATUS.unsupported, "info-circle")
    case "no-account":
      return section(copy.SPONSORSHIP_STATUS.noAccount, "info-circle")
    case "not-subscribed": {
      // The first sponsored batch opens the allowance and spends one of its uses.
      const { maxTx, renews, refillPeriodSeconds } = sponsorship
      return section(
        copy.SPONSORSHIP_STATUS.notSubscribed,
        "info-circle",
        [
          { label: copy.SPONSORSHIP_ROW.firstAllowance, value: String(maxTx) },
          renewsRow(renews, refillPeriodSeconds, "it opened"),
        ],
        [copy.firstAllowanceNote(maxTx), ...renewalNotes(renews)],
      )
    }
    case "available": {
      const { uses, maxTx, renews, refillPeriodSeconds } = sponsorship
      return section(
        copy.usesLeft(uses),
        "check-circle",
        [
          ...(maxTx === undefined
            ? []
            : [{ label: copy.SPONSORSHIP_ROW.allowance, value: String(maxTx) }]),
          ...usageRows(sponsorship.usage),
          renewsRow(renews, refillPeriodSeconds, "the last renewal"),
        ],
        renewalNotes(renews),
      )
    }
    case "renewal-unknown": {
      // A stored zero on a renewing rail never holds an action back: the chain decides.
      const { maxTx, refillPeriodSeconds } = sponsorship
      return section(
        copy.SPONSORSHIP_STATUS.renewalUnknown,
        "info-circle",
        [
          { label: copy.SPONSORSHIP_ROW.allowance, value: String(maxTx) },
          ...usageRows(sponsorship.usage),
          renewsRow(true, refillPeriodSeconds, "the last renewal"),
        ],
        [copy.RENEWAL_UNKNOWN_NOTE, copy.RENEWAL_NOTE],
      )
    }
    case "spent":
      return section(
        copy.SPONSORSHIP_STATUS.spent,
        "x-circle",
        [
          ...usageRows(sponsorship.usage),
          { label: copy.SPONSORSHIP_ROW.renews, value: copy.RENEWS_VALUE.no },
        ],
        [copy.NO_RENEWAL_NOTE],
      )
  }
}

export function aboutLimitsView(facts: AboutLimitsFacts): AboutLimitsView {
  return {
    operation: operationView(facts.product),
    sponsorship: sponsorshipView(facts.sponsorship),
  }
}

/** The section a caller opens the sheet on: the per-transaction limit or sponsorship. */
export type LimitsTopic = "limit" | "sponsorship"
