import { directQuote, type ExecutorTerms, type QueryState } from "@obsidion/front-core/headless"
import {
  DEFAULT_PRESET,
  DONATION_PRESETS,
  dollarsAtomic,
  donationMaxAtomic,
} from "../../donate/donationAmounts"
import { withdrawalMaxAtomic } from "../../limits/withdrawalLimit"

export type DonateChoice =
  | { kind: "preset"; atomic: bigint }
  | { kind: "other"; text: string; atomic?: bigint }

export interface DonateState {
  choice: DonateChoice
  accepted: boolean
  confirming: boolean
}

export interface DonateLimits {
  terms: boolean
  maxAtomic: bigint | undefined
}

export type DonateEvent =
  | { type: "pick"; choice: DonateChoice }
  | { type: "accept"; accepted: boolean }
  | { type: "confirm"; limits: DonateLimits }
  | { type: "close" }

export type DonateBlock = "amount" | "unpriced" | "over" | "terms"

export function donateBlock(s: DonateState, limits: DonateLimits): DonateBlock | undefined {
  const { atomic } = s.choice
  if (atomic === undefined) return "amount"
  if (limits.maxAtomic === undefined) return "unpriced"
  if (atomic > limits.maxAtomic) return "over"
  return limits.terms && !s.accepted ? "terms" : undefined
}

const UNBOUNDED = 2n ** 128n

export function selectDonationMax(
  executor: QueryState<ExecutorTerms>,
  txAmountCap: bigint | undefined,
  decimals: number,
): bigint | undefined {
  const feeAtomic = directQuote(executor, 0n, undefined).fee?.floorAtomic
  const limitAtomic = withdrawalMaxAtomic(UNBOUNDED, txAmountCap, decimals)
  return donationMaxAtomic(limitAtomic, feeAtomic, decimals)
}

export function donateStart(amount: bigint | undefined, decimals: number): DonateState {
  const dollars = amount ?? DEFAULT_PRESET
  const atomic = dollarsAtomic(dollars, decimals)
  const choice: DonateChoice = (DONATION_PRESETS as readonly bigint[]).includes(dollars)
    ? { kind: "preset", atomic }
    : { kind: "other", text: String(dollars), atomic }
  return { choice, accepted: false, confirming: false }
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
