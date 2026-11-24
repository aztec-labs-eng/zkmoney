/** The donate page's state: the amount, the donor's acceptance, the sheet and the donation's send. */
import type { Failure } from "@obsidion/core/errors"
import { DEFAULT_PRESET, DONATION_PRESETS, dollarsAtomic } from "../../donate/donationAmounts"
import type { WithdrawStage } from "../withdraw/withdrawGateway"

/** A preset, or Other as typed with its amount. Amounts are in base units. */
export type DonateChoice =
  | { kind: "preset"; atomic: bigint }
  | { kind: "other"; text: string; atomic?: bigint }

export interface DonateState {
  choice: DonateChoice
  /** The donor ticked the link's terms. */
  accepted: boolean
  /** The sheet is up: an account's confirm, or a visitor's log-in or sign-up choice. */
  confirming: boolean
  /** The donation is on its way through these stages. */
  stage?: WithdrawStage
  /** What was donated, once the burn is away. */
  donated?: bigint
  /** The last try sent nothing. */
  failure?: Pick<Failure, "code">
}

/** What a donation may be, from the latest render. */
export interface DonateLimits {
  /** The link has terms the donor must accept. */
  terms: boolean
  /** The most one donation lands; undefined until priced. */
  maxAtomic: bigint | undefined
  /** An account's fee and spendable balance; undefined until read. */
  account?: { feeAtomic: bigint | undefined; balanceAtomic: bigint | undefined }
}

export type DonateEvent =
  | { type: "preset"; atomic: bigint }
  | { type: "other"; text: string; atomic: bigint | undefined }
  | { type: "accept"; accepted: boolean }
  /** A visitor's Donate: the log-in or sign-up choice. */
  | { type: "choose"; limits: DonateLimits }
  /** An account's Donate, a failed try's included: the confirm sheet. */
  | { type: "confirm"; limits: DonateLimits }
  | { type: "close" }
  /** The confirm sheet's Donate: the send starts. */
  | { type: "send"; limits: DonateLimits }
  | { type: "staged"; stage: WithdrawStage }
  | { type: "donated"; atomic: bigint }
  | { type: "failed"; failure: Pick<Failure, "code"> }
  | { type: "cancelled" }

/** Why Donate can't go ahead now, the first reason only; undefined when it can. */
export type DonateBlock = "busy" | "amount" | "unpriced" | "over" | "terms" | "unread" | "short"

export function donateBlock(s: DonateState, limits: DonateLimits): DonateBlock | undefined {
  const { atomic } = s.choice
  if (s.stage || s.donated !== undefined) return "busy"
  if (atomic === undefined) return "amount"
  if (limits.maxAtomic === undefined) return "unpriced"
  if (atomic > limits.maxAtomic) return "over"
  if (limits.account) {
    const { feeAtomic, balanceAtomic } = limits.account
    if (balanceAtomic === undefined) return "unread"
    if (feeAtomic === undefined) return "unpriced"
    if (atomic + feeAtomic > balanceAtomic) return "short"
  }
  return limits.terms && !s.accepted ? "terms" : undefined
}

/** What an account's send burns, the fee included; undefined when it can't go ahead. */
export function donationBurn(s: DonateState, limits: DonateLimits): bigint | undefined {
  const fee = limits.account?.feeAtomic
  if (!s.confirming || donateBlock(s, limits) || fee === undefined) return undefined
  return s.choice.atomic === undefined ? undefined : s.choice.atomic + fee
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
    case "preset":
      if (s.stage || s.donated !== undefined) return s
      return { ...s, choice: { kind: "preset", atomic: e.atomic } }
    case "other":
      if (s.stage || s.donated !== undefined) return s
      return { ...s, choice: { kind: "other", text: e.text, atomic: e.atomic } }
    case "accept":
      if (s.stage || s.donated !== undefined) return s
      return { ...s, accepted: e.accepted }
    case "choose":
      if (e.limits.account || donateBlock(s, e.limits)) return s
      return { ...s, confirming: true }
    case "confirm":
      if (!e.limits.account || donateBlock(s, e.limits)) return s
      return { ...s, confirming: true, failure: undefined }
    case "close":
      return s.stage || !s.confirming ? s : { ...s, confirming: false }
    case "send":
      if (donationBurn(s, e.limits) === undefined) return s
      return { ...s, stage: "building", failure: undefined }
    case "staged":
      // The sheet holds through the passkey; the proof shows on the page.
      if (!s.stage) return s
      return { ...s, stage: e.stage, confirming: e.stage === "building" && s.confirming }
    case "donated":
      if (!s.stage) return s
      return { ...s, confirming: false, stage: undefined, donated: e.atomic }
    case "failed":
      if (!s.stage) return s
      return { ...s, confirming: false, stage: undefined, failure: e.failure }
    case "cancelled":
      if (!s.stage) return s
      return { ...s, stage: undefined }
  }
}
