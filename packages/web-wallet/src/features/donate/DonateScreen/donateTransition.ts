import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { DonationLink } from "@obsidion/sdk"
import type { WithdrawStage } from "@obsidion/wallet-features/engine/withdraw/withdrawGateway"

/** The amounts a donor picks from, in dollars. */
export const DONATION_PRESETS = [10, 50, 100] as const

/** A preset, or the donor's own whole-dollar amount as typed. */
export type DonateChoice = { kind: "preset"; dollars: number } | { kind: "other"; text: string }

export interface DonateState {
  choice: DonateChoice
  /** The confirm sheet is up. */
  confirming: boolean
  /** The donation is on its way through these stages. */
  stage?: WithdrawStage
  /** Dollars donated, once the burn is sent. */
  donated?: number
  failed: boolean
}

/** Where a dev mock opens the page: a visitor's, or an account's in `state`. */
export interface DonateStart {
  link: DonationLink
  code: string
  amount?: number
  state?: Partial<DonateState>
  visitor?: boolean
  /** A visitor's log-in or sign-up choice is up. */
  choosing?: boolean
}

export type DonateEvent =
  | { type: "preset"; dollars: number }
  | { type: "other"; text: string }
  | { type: "confirm" }
  | { type: "close" }
  | { type: "staged"; stage: WithdrawStage }
  | { type: "donated"; dollars: number }
  | { type: "failed" }
  | { type: "cancelled" }
  | { type: "retry" }

/** Where the page opens: `?amount=` picks its preset, or fills Other with it. */
export function initialChoice(amount: number | undefined): DonateChoice {
  if (amount === undefined) return { kind: "preset", dollars: 50 }
  return (DONATION_PRESETS as readonly number[]).includes(amount)
    ? { kind: "preset", dollars: amount }
    : { kind: "other", text: String(amount) }
}

/** The whole dollars a `?amount=` names, or undefined. */
export function amountParam(text: string | null): number | undefined {
  if (!text || !/^\d{1,6}$/.test(text)) return undefined
  const dollars = Number(text)
  return dollars > 0 ? dollars : undefined
}

/** The dollars chosen: a preset, or Other's whole dollars. Undefined while Other holds none. */
export function chosenDollars(choice: DonateChoice): number | undefined {
  return choice.kind === "preset" ? choice.dollars : amountParam(choice.text.trim())
}

export const dollarsAtomic = (dollars: number): bigint =>
  BigInt(dollars) * 10n ** BigInt(DEFAULT_DECIMALS)

/** The most whole dollars one donation lands: the withdrawal limit, less the fee it pays. */
export function donationMaxDollars(limitAtomic: bigint | undefined, feeAtomic: bigint | undefined) {
  if (limitAtomic === undefined || feeAtomic === undefined || limitAtomic <= feeAtomic)
    return undefined
  return Number((limitAtomic - feeAtomic) / 10n ** BigInt(DEFAULT_DECIMALS))
}

export function donateTransition(s: DonateState, e: DonateEvent): DonateState {
  switch (e.type) {
    case "preset":
      return { ...s, choice: { kind: "preset", dollars: e.dollars } }
    case "other":
      return { ...s, choice: { kind: "other", text: e.text } }
    case "confirm":
      return { ...s, confirming: true, failed: false }
    case "close":
      return s.stage ? s : { ...s, confirming: false }
    case "staged":
      // The sheet holds through the passkey; the proof shows on the page.
      return { ...s, stage: e.stage, confirming: e.stage === "building" && s.confirming }
    case "donated":
      return { ...s, confirming: false, stage: undefined, donated: e.dollars }
    case "failed":
      return { ...s, confirming: false, stage: undefined, failed: true }
    case "cancelled":
      return { ...s, stage: undefined }
    case "retry":
      return { ...s, failed: false }
  }
}
