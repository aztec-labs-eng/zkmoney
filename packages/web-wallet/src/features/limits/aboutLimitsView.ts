/**
 * Copy for the About limits sheet. The sheet explains three separate controls: the per-transaction
 * product maximum, the deposit capacity every user shares, and the account's sponsored-transaction
 * allowance. Every value is supplied by its owner; a value that was not read stays unknown rather
 * than falling back to a default.
 */
import type { IconName } from "@obsidion/web-ds"
import { ALLOWANCE_SCOPE, formatPeriod } from "../allowance/allowanceView"
import {
  capacityAmount,
  CAPACITY_CHECKING,
  CAPACITY_NOT_RESERVED_NOTE,
  CAPACITY_UNAVAILABLE,
} from "../deposit/fundingCapacity"
import { DEPOSIT_LIMIT_BASIS, nominalValuationNote, WITHDRAWAL_LIMIT_BASIS } from "./publicLimit"

/** Product maximum for one kind of transaction, as the product-limit policy defines it. */
export interface OperationLimitFact {
  /** Decimal USD string. */
  maximumUsd: string
  /** Deposits count the value sent; withdrawals count the balance debit. Both include fees. */
  basis: "sent-including-fees" | "debited-including-fees"
}

/** The tokens the policy values at a fixed $1 each. It is not a market price. */
export interface NominalValuationFact {
  tokens: string[]
}

export interface ProductLimitFacts {
  deposit?: OperationLimitFact
  withdrawal?: OperationLimitFact
  valuation?: NominalValuationFact
}

export type CapacityReadState = "loading" | "fresh" | "stale" | "unavailable" | "unsupported"

/** One read of the shared deposit capacity, in the settlement token's base units. */
export interface CapacityObservation {
  available: bigint
  ceiling: bigint
  ratePerSecond: bigint
  decimals: number
  tokenSymbol: string
  /** Epoch ms. */
  observedAt: number
}

export interface CapacityFacts {
  state: CapacityReadState
  /** Shown only for a fresh or stale read. */
  observation?: CapacityObservation
  /** The available figure in the funding panel's words; the view formats `observation` without it. */
  label?: string
  /** The funding panel's sentence for a current read, such as low or no capacity. */
  notice?: string
  /** The funding panel offers Check again for this current read. */
  offerRetry?: boolean
}

/** `general`: no capacity source is connected, so only the explanation is shown. */
export type CapacityViewState = CapacityReadState | "general"

/**
 * `refill-due`: no stored uses, but the next eligible action renews the allowance. `exhausted`: a
 * renewing allowance is used up; without `renewsAt` the wallet cannot tell whether it can renew yet.
 * `spent`: a non-renewing allowance is used up.
 */
export type SponsorshipFacts =
  | { state: "loading" | "unavailable" | "unsupported" | "no-account" }
  | { state: "not-subscribed"; maxTx: number; renews?: boolean; refillPeriodSeconds?: number }
  | { state: "available"; uses: number; renews?: boolean; refillPeriodSeconds?: number }
  | { state: "refill-due"; refillPeriodSeconds?: number }
  | {
      state: "exhausted"
      /** Wall-clock epoch ms, converted by the caller from chain seconds. */
      renewsAt?: number
      refillPeriodSeconds?: number
    }
  | { state: "spent" }

export type SponsorshipState = SponsorshipFacts["state"]

export interface AboutLimitsFacts {
  product: ProductLimitFacts
  capacity?: CapacityFacts
  sponsorship: SponsorshipFacts
}

export interface AboutLimitsFormat {
  /** Clock time of a capacity read. */
  time: (ms: number) => string
  /** Date and time of an allowance renewal. */
  dateTime: (ms: number) => string
}

const DEFAULT_FORMAT: AboutLimitsFormat = {
  time: (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  dateTime: (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
}

export type LimitsStatusIcon = Extract<
  IconName,
  "hourglass" | "check-circle" | "clock" | "alert-triangle" | "info-circle" | "x-circle"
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
  capacity: LimitsSectionView<CapacityViewState> & { canRetry: boolean }
  sponsorship: LimitsSectionView<SponsorshipState> & { canRetry: boolean }
}

export const CAPACITY_DISCLOSURE =
  "Capacity is shared by everyone and refills continuously. It does not reset at midnight."

const NO_REFILL_DISCLOSURE =
  "Capacity is shared by everyone. No automatic refill is configured. It does not reset at midnight."

const UNAVAILABLE = "Unavailable"

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")

function usdLabel(decimal: string): string | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(decimal)
  if (!match) return undefined
  const cents = match[2]?.replace(/0+$/, "")
  return `$${group(match[1])}${cents ? `.${cents.padEnd(2, "0")}` : ""}`
}

function rateLabel({ ratePerSecond, decimals, tokenSymbol }: CapacityObservation): string {
  if (ratePerSecond === 0n) return "No automatic refill"
  const perMinute = ratePerSecond * 60n
  const cent = 10n ** BigInt(Math.max(decimals - 2, 0))
  return perMinute < cent
    ? `Less than 0.01 ${tokenSymbol} per minute`
    : `${capacityAmount(perMinute, decimals, tokenSymbol)} per minute`
}

function orList(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`
}

function operationView(product: ProductLimitFacts): AboutLimitsView["operation"] {
  const deposit = product.deposit && usdLabel(product.deposit.maximumUsd)
  const withdrawal = product.withdrawal && usdLabel(product.withdrawal.maximumUsd)
  const notes: string[] = []
  const basis = (kind: string, fact: OperationLimitFact) =>
    `Maximum per ${kind} is the amount ${
      fact.basis === "sent-including-fees" ? DEPOSIT_LIMIT_BASIS : WITHDRAWAL_LIMIT_BASIS
    }.`
  if (deposit) notes.push(basis("deposit", product.deposit!))
  if (withdrawal) notes.push(basis("withdrawal", product.withdrawal!))
  const tokens = product.valuation?.tokens ?? []
  if ((deposit || withdrawal) && tokens.length > 0) {
    notes.push(
      nominalValuationNote(orList(tokens)),
      "It does not set how much a converted deposit credits or how much deposit capacity it uses.",
    )
  }
  if (deposit || withdrawal) {
    notes.push(
      "The limit applies to each transaction and does not change over time. There is no daily limit per person on the amount you move, and no limit on your balance.",
    )
  }
  // A deposit address is single-use, so a larger deposit is several deposits, not several transfers.
  if (deposit) {
    notes.push(
      "To deposit more, make separate deposits. Each one uses a new address and pays its own fee.",
    )
  }
  if (withdrawal)
    notes.push("To withdraw more, make separate withdrawals. Each one pays its own fee.")
  return {
    state: deposit && withdrawal ? "known" : deposit || withdrawal ? "partial" : "unknown",
    rows: [
      { label: "Per deposit", value: deposit || UNAVAILABLE },
      { label: "Per withdrawal", value: withdrawal || UNAVAILABLE },
    ],
    notes,
  }
}

const CAPACITY_STATUS: Record<CapacityReadState, { text: string; icon: LimitsStatusIcon }> = {
  loading: { text: CAPACITY_CHECKING, icon: "hourglass" },
  fresh: { text: "Capacity up to date", icon: "check-circle" },
  stale: { text: "Capacity out of date", icon: "clock" },
  unavailable: { text: CAPACITY_UNAVAILABLE, icon: "alert-triangle" },
  unsupported: { text: "Capacity can't be checked on this network.", icon: "info-circle" },
}

const WITHDRAWALS_NOTE = "Withdrawals do not restore deposit capacity."

function capacityView(
  capacity: CapacityFacts | undefined,
  format: AboutLimitsFormat,
): AboutLimitsView["capacity"] {
  if (!capacity) {
    return {
      state: "general",
      rows: [],
      notes: [CAPACITY_DISCLOSURE, WITHDRAWALS_NOTE, CAPACITY_NOT_RESERVED_NOTE],
      canRetry: false,
    }
  }
  const read = capacity.state === "fresh" || capacity.state === "stale"
  // A read state without its values is shown as a failed read, never as zero capacity.
  const state = read && !capacity.observation ? "unavailable" : capacity.state
  const observation = read ? capacity.observation : undefined
  const rows = observation
    ? [
        {
          label: "Available",
          value:
            capacity.label ??
            capacityAmount(observation.available, observation.decimals, observation.tokenSymbol),
        },
        {
          label: "Total capacity",
          value: capacityAmount(observation.ceiling, observation.decimals, observation.tokenSymbol),
        },
        { label: "Refill rate", value: rateLabel(observation) },
        { label: "Last checked", value: format.time(observation.observedAt) },
      ]
    : []
  const noRefill = observation?.ratePerSecond === 0n
  return {
    state,
    status:
      state === "fresh" && capacity.notice
        ? { text: capacity.notice, icon: "alert-triangle" }
        : CAPACITY_STATUS[state],
    rows,
    notes: [
      noRefill ? NO_REFILL_DISCLOSURE : CAPACITY_DISCLOSURE,
      WITHDRAWALS_NOTE,
      CAPACITY_NOT_RESERVED_NOTE,
    ],
    canRetry:
      state === "stale" || state === "unavailable" || (state === "fresh" && !!capacity.offerRetry),
  }
}

// The contract renews only a used-up allowance, on the first eligible action once the period has
// passed; while uses remain, each action spends one.
function renewalNote(refillPeriodSeconds?: number, since = "its last renewal"): string {
  const wait = refillPeriodSeconds
    ? `at least ${formatPeriod(refillPeriodSeconds)} after ${since}`
    : `a set time after ${since}`
  return `Once used up, it renews on your first eligible action ${wait}. It does not reset at midnight.`
}

function renewsRow(
  renews: boolean | undefined,
  refillPeriodSeconds: number | undefined,
  since: string,
) {
  const value =
    renews === undefined
      ? "Unknown"
      : !renews
      ? "No"
      : refillPeriodSeconds
      ? `When used up, ${formatPeriod(refillPeriodSeconds)} after ${since}`
      : "When used up"
  return { label: "Renews", value }
}

const SCOPE_NOTE = ALLOWANCE_SCOPE

const NO_RENEWAL_NOTE = "This allowance does not renew."

const status = (text: string, icon: LimitsStatusIcon) => ({ text, icon })

function sponsorshipView(
  sponsorship: SponsorshipFacts,
  format: AboutLimitsFormat,
): AboutLimitsView["sponsorship"] {
  const section = (
    text: string,
    icon: LimitsStatusIcon,
    rows: LimitsRow[] = [],
    notes: string[] = [],
  ): AboutLimitsView["sponsorship"] => ({
    state: sponsorship.state,
    status: status(text, icon),
    rows,
    notes: [SCOPE_NOTE, ...notes],
    canRetry: sponsorship.state === "unavailable",
  })
  switch (sponsorship.state) {
    case "loading":
      return section("Checking sponsored transactions…", "hourglass")
    case "unavailable":
      return section("Sponsored transactions could not be checked.", "alert-triangle")
    case "unsupported":
      return section(
        "Sponsored transaction details are not available for this deployment.",
        "info-circle",
      )
    case "no-account":
      return section("Sponsored transactions come with a zk.money account.", "info-circle")
    case "not-subscribed": {
      // The first sponsored batch opens the allowance and spends one of its uses.
      const { maxTx, renews, refillPeriodSeconds } = sponsorship
      return section(
        "Sponsored transactions not started yet",
        "info-circle",
        [
          { label: "First allowance", value: String(maxTx) },
          renewsRow(renews, refillPeriodSeconds, "it opened"),
        ],
        [
          maxTx === 1
            ? "Your first sponsored transaction opens a one-use allowance and uses it."
            : `Your first sponsored transaction opens an allowance of ${maxTx} and uses one of them.`,
          ...(renews
            ? [renewalNote(refillPeriodSeconds, "it opened")]
            : renews === false
            ? [NO_RENEWAL_NOTE]
            : []),
        ],
      )
    }
    case "available": {
      const { uses, renews, refillPeriodSeconds } = sponsorship
      return section(
        `${uses} sponsored ${uses === 1 ? "transaction" : "transactions"} available`,
        "check-circle",
        [
          { label: "Available", value: String(uses) },
          renewsRow(renews, refillPeriodSeconds, "the last renewal"),
        ],
        renews ? [renewalNote(refillPeriodSeconds)] : renews === false ? [NO_RENEWAL_NOTE] : [],
      )
    }
    case "refill-due":
      return section(
        "Sponsored transactions renew on your next eligible action",
        "check-circle",
        [{ label: "Renews", value: "On your next eligible action" }],
        [renewalNote(sponsorship.refillPeriodSeconds)],
      )
    case "exhausted": {
      const { renewsAt, refillPeriodSeconds } = sponsorship
      if (renewsAt === undefined) {
        return section(
          "Sponsored transactions used up; renewal time unavailable",
          "clock",
          [{ label: "Next renewal", value: "Renewal time unavailable" }],
          [
            renewalNote(refillPeriodSeconds),
            "The wallet cannot tell when it renews. Your next eligible action may still be sponsored.",
          ],
        )
      }
      return section(
        "Sponsored transactions used up until they renew",
        "clock",
        [{ label: "Next renewal", value: format.dateTime(renewsAt) }],
        [renewalNote(refillPeriodSeconds), "Actions that need sponsorship wait until it renews."],
      )
    }
    case "spent":
      return section(
        "Sponsored transactions used up",
        "x-circle",
        [{ label: "Renews", value: "No" }],
        [NO_RENEWAL_NOTE],
      )
  }
}

export function aboutLimitsView(
  facts: AboutLimitsFacts,
  format: AboutLimitsFormat = DEFAULT_FORMAT,
): AboutLimitsView {
  return {
    operation: operationView(facts.product),
    capacity: capacityView(facts.capacity, format),
    sponsorship: sponsorshipView(facts.sponsorship, format),
  }
}
