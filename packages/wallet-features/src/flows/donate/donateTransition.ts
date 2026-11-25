/** The donate page's state: the amount, the donor's acceptance, and the sheet Donate opens. */
import { directQuote, type ExecutorTerms, type QueryState } from "@obsidion/front-core/headless"
import {
  DEFAULT_PRESET,
  DONATION_PRESETS,
  dollarsAtomic,
  donationMaxAtomic,
} from "../../donate/donationAmounts"
import { withdrawalMaxAtomic } from "../../limits/withdrawalLimit"

/** A preset, or Other as typed with its amount. Amounts are in base units. */
export type DonateChoice =
  | { kind: "preset"; atomic: bigint }
  | { kind: "other"; text: string; atomic?: bigint }

export interface DonateState {
  choice: DonateChoice
  accepted: boolean
  /** Donate is open: a visitor's log-in or sign-up choice, or an account's Withdraw flow. */
  confirming: boolean
}

/** What a donation may be, from the latest render. */
export interface DonateLimits {
  terms: boolean
  /** The most one donation lands; undefined until priced. */
  maxAtomic: bigint | undefined
}

export type DonateEvent =
  | { type: "pick"; choice: DonateChoice }
  | { type: "accept"; accepted: boolean }
  | { type: "confirm"; limits: DonateLimits }
  | { type: "close" }

/** Why Donate can't go ahead now, the first reason only; undefined when it can. */
export type DonateBlock = "amount" | "unpriced" | "over" | "terms"

export function donateBlock(s: DonateState, limits: DonateLimits): DonateBlock | undefined {
  const { atomic } = s.choice
  if (atomic === undefined) return "amount"
  if (limits.maxAtomic === undefined) return "unpriced"
  if (atomic > limits.maxAtomic) return "over"
  return limits.terms && !s.accepted ? "terms" : undefined
}

/** Any balance: the limit alone bounds a donation. */
const UNBOUNDED = 2n ** 128n

/** The most a donation lands: the withdrawal limit less the direct withdrawal's fee. */
export function selectDonationMax(
  executor: QueryState<ExecutorTerms>,
  txAmountCap: bigint | undefined,
  decimals: number,
): bigint | undefined {
  const feeAtomic = directQuote(executor, 0n, undefined).fee?.floorAtomic
  const limitAtomic = withdrawalMaxAtomic(UNBOUNDED, txAmountCap, decimals)
  return donationMaxAtomic(limitAtomic, feeAtomic, decimals)
}

/** Where the page opens: `amount` whole dollars picks its preset, or fills Other. */
export function donateStart(
  amount: bigint | undefined,
  decimals: number,
  start?: Partial<DonateState>,
): DonateState {
  const dollars = amount ?? DEFAULT_PRESET
  const atomic = dollarsAtomic(dollars, decimals)
  const choice: DonateChoice = (DONATION_PRESETS as readonly bigint[]).includes(dollars)
    ? { kind: "preset", atomic }
    : { kind: "other", text: String(dollars), atomic }
  return { choice, accepted: false, confirming: false, ...start }
}

export function donateTransition(s: DonateState, e: DonateEvent): DonateState {
  switch (e.type) {
    case "pick":
      return { ...s, choice: e.choice }
    case "accept":
      return { ...s, accepted: e.accepted }
    case "confirm":
      return donateBlock(s, e.limits) ? s : { ...s, confirming: true }
    case "close":
      return s.confirming ? { ...s, confirming: false } : s
  }
}
